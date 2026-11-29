package server

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const defaultAIHosts = "api.openai.com,openrouter.ai,api.groq.com"
const maxAIImageMiB = 20
const maxAITimeoutSeconds = 120

type aiConfig struct {
	secretKey  [32]byte
	hasSecret  bool
	hosts      map[string]bool
	imageBytes int
	timeout    time.Duration
}

func readAIConfig(getenv func(string) string) (aiConfig, error) {
	var cfg aiConfig
	if source := getenv("QUOLL_SECRET_KEY"); source != "" {
		encoding := base64.StdEncoding
		if !strings.HasSuffix(source, "=") {
			encoding = base64.RawStdEncoding
		}
		key, err := encoding.Strict().DecodeString(source)
		if err != nil || len(key) != len(cfg.secretKey) {
			return cfg, errors.New("QUOLL_SECRET_KEY must contain 32 base64-encoded bytes")
		}
		copy(cfg.secretKey[:], key)
		cfg.hasSecret = true
	}
	if raw := getenv("AI_ALLOWED_HOSTS"); raw != "" {
		cfg.hosts = make(map[string]bool)
		for host := range strings.SplitSeq(raw, ",") {
			host, ok := aiHostname(strings.TrimSpace(host))
			if !ok {
				return cfg, errors.New("AI_ALLOWED_HOSTS must contain comma-separated hostnames or IP addresses")
			}
			cfg.hosts[host] = true
		}
	}
	if raw := getenv("AI_MAX_IMAGE_MB"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > maxAIImageMiB {
			return cfg, fmt.Errorf("AI_MAX_IMAGE_MB must be between 1 and %d", maxAIImageMiB)
		}
		cfg.imageBytes = value << 20
	}
	if raw := getenv("AI_TIMEOUT_SECONDS"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > maxAITimeoutSeconds {
			return cfg, fmt.Errorf("AI_TIMEOUT_SECONDS must be between 1 and %d", maxAITimeoutSeconds)
		}
		cfg.timeout = time.Duration(value) * time.Second
	}
	return cfg, nil
}

func (cfg *aiConfig) defaults() {
	if cfg.hosts == nil {
		cfg.hosts = make(map[string]bool)
		for host := range strings.SplitSeq(defaultAIHosts, ",") {
			cfg.hosts[host] = true
		}
	}
	if cfg.imageBytes == 0 {
		cfg.imageBytes = maxAIImageMiB << 20
	}
	if cfg.timeout == 0 {
		cfg.timeout = maxAITimeoutSeconds * time.Second
	}
}

func newAIProxy(dataDir string, cfg aiConfig) (*aiProxy, error) {
	cfg.defaults()
	key := cfg.secretKey
	if !cfg.hasSecret {
		var err error
		key, err = loadAISecret(filepath.Join(dataDir, "secret.key"))
		if err != nil {
			return nil, err
		}
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	var dialer net.Dialer
	return &aiProxy{
		aead: gcm, client: newAIClient(cfg, net.DefaultResolver.LookupNetIP, dialer.DialContext),
		hosts: cfg.hosts, imageBytes: cfg.imageBytes,
	}, nil
}

func loadAISecret(path string) ([32]byte, error) {
	var key [32]byte
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		if _, err := rand.Read(key[:]); err != nil {
			return key, err
		}
		f, createErr := os.CreateTemp(filepath.Dir(path), ".secret-*")
		if createErr != nil {
			return key, createErr
		}
		defer os.Remove(f.Name())
		_, writeErr := f.Write(key[:])
		if err := errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
			return key, err
		}
		// Publish a complete key atomically without overwriting a concurrent initializer.
		if err := os.Link(f.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
			return key, err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return key, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0o600 || info.Size() != int64(len(key)) {
		return key, errors.New("secret.key must be a 32-byte regular file with 0600 permissions")
	}
	f, err := os.Open(path)
	if err != nil {
		return key, err
	}
	defer f.Close()
	_, err = io.ReadFull(f, key[:])
	return key, err
}

var errAIDestination = errors.New("AI provider destination is not permitted")

func aiHostname(value string) (string, bool) {
	if ip, err := netip.ParseAddr(value); err == nil {
		return ip.String(), ip.Zone() == ""
	}
	name := strings.ToLower(strings.TrimSuffix(value, "."))
	if len(name) > 253 {
		return "", false
	}
	for label := range strings.SplitSeq(name, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return "", false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return "", false
			}
		}
	}
	return name, true
}

func aiProviderURL(raw string, hosts map[string]bool) (*url.URL, string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Opaque != "" || u.User != nil ||
		u.RawQuery != "" || u.ForceQuery || strings.Contains(raw, "#") {
		return nil, "", errAIDestination
	}
	host, ok := aiHostname(u.Hostname())
	if !ok || !hosts[host] {
		return nil, "", errAIDestination
	}
	if ip, err := netip.ParseAddr(host); err == nil && !publicAIAddress(ip) {
		return nil, "", errAIDestination
	}
	port := "443"
	if value := u.Port(); value != "" {
		n, err := strconv.ParseUint(value, 10, 16)
		if err != nil || n == 0 {
			return nil, "", errAIDestination
		}
		port = strconv.FormatUint(n, 10)
	}
	u.Host = net.JoinHostPort(host, port)
	if port == "443" {
		u.Host = host
		if strings.Contains(host, ":") {
			u.Host = "[" + host + "]"
		}
	}
	return u, "https://" + u.Host, nil
}

func newAIClient(
	cfg aiConfig,
	lookup func(context.Context, string, string) ([]netip.Addr, error),
	dial func(context.Context, string, string) (net.Conn, error),
) *http.Client {
	transport := &http.Transport{
		DisableKeepAlives: true, MaxResponseHeaderBytes: 32 << 10,
		TLSHandshakeTimeout: 10 * time.Second,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, min(cfg.timeout, 10*time.Second))
			defer cancel()
			host, port, err := net.SplitHostPort(address)
			if err != nil || !cfg.hosts[host] {
				return nil, errAIDestination
			}
			ip, err := netip.ParseAddr(host)
			ips := []netip.Addr{ip}
			if err != nil {
				ips, err = lookup(ctx, "ip", host+".")
				if err != nil {
					return nil, err
				}
			}
			if len(ips) == 0 {
				return nil, errAIDestination
			}
			for _, ip := range ips {
				if !publicAIAddress(ip) {
					return nil, errAIDestination
				}
			}
			var dialErr error
			for _, ip := range ips {
				conn, err := dial(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
				if err == nil {
					return conn, nil
				}
				dialErr = err
			}
			return nil, dialErr
		},
	}
	return &http.Client{
		Transport: transport, Timeout: cfg.timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

var aiNonpublic = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("168.63.129.16/32"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var aiGlobalIPv6 = netip.MustParsePrefix("2000::/3")

func publicAIAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	if ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Is6() && !aiGlobalIPv6.Contains(ip) {
		return false
	}
	for _, prefix := range aiNonpublic {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}
