package server

import (
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

type Config struct {
	ai                  aiConfig
	Host, Port          string
	DataDir, AdminUser  string
	AdminPassword       string
	PublicURL           string
	TrustedProxies      []netip.Prefix
	SessionDays         int
	Version             string
	AuthEnabled         bool
	AllowInsecurePublic bool
}

func EnvConfig(getenv func(string) string, version string) (Config, error) {
	cfg := Config{
		Host: getenv("HOST"), Port: getenv("PORT"), DataDir: getenv("DATA_DIR"),
		AdminUser: getenv("ADMIN_USER"), AdminPassword: getenv("ADMIN_PASSWORD"), Version: version,
		PublicURL:           getenv("PUBLIC_URL"),
		AllowInsecurePublic: getenv("ALLOW_INSECURE_PUBLIC") == "1",
	}
	switch getenv("AUTH") {
	case "", "off":
	case "on":
		cfg.AuthEnabled = true
	default:
		return Config{}, fmt.Errorf("AUTH must be off or on")
	}
	if cfg.AuthEnabled {
		ai, err := readAIConfig(getenv)
		if err != nil {
			return Config{}, err
		}
		cfg.ai = ai
	}
	if value := getenv("SESSION_DAYS"); value != "" {
		days, err := strconv.Atoi(value)
		if err != nil || days < 1 {
			return Config{}, fmt.Errorf("SESSION_DAYS must be a positive integer")
		}
		cfg.SessionDays = days
	}
	if value := getenv("TRUSTED_PROXIES"); value != "" {
		for proxy := range strings.SplitSeq(value, ",") {
			prefix, err := netip.ParsePrefix(strings.TrimSpace(proxy))
			if err != nil {
				return Config{}, fmt.Errorf("TRUSTED_PROXIES must contain comma-separated CIDRs")
			}
			cfg.TrustedProxies = append(cfg.TrustedProxies, prefix)
		}
	}
	cfg.defaults()
	return cfg, cfg.validate()
}

func (c *Config) defaults() {
	if c.Host == "" {
		c.Host = "127.0.0.1"
	}
	if c.Port == "" {
		c.Port = "8080"
	}
	if c.DataDir == "" {
		c.DataDir = "data"
	}
	if c.AdminUser == "" {
		c.AdminUser = "Admin"
	}
	if c.Version == "" {
		c.Version = "dev"
	}
	if c.SessionDays == 0 {
		c.SessionDays = 30
	}
}

func (c Config) Addr() string {
	host := c.Host
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, c.Port)
}

func (c Config) validate() error {
	port, err := strconv.ParseUint(c.Port, 10, 16)
	if err != nil || port == 0 {
		return fmt.Errorf("PORT must be an integer from 1 to 65535")
	}
	if !validUsername(c.AdminUser) {
		return fmt.Errorf("ADMIN_USER must contain 3–32 ASCII letters, digits, periods, underscores or hyphens")
	}
	if c.AuthEnabled && c.AdminPassword != "" && !validPassword(c.AdminPassword) {
		return fmt.Errorf("ADMIN_PASSWORD must contain 10–128 characters")
	}
	if c.SessionDays < 1 || c.SessionDays > 36500 {
		return fmt.Errorf("SESSION_DAYS must be between 1 and 36500")
	}
	if c.PublicURL != "" {
		u, err := url.Parse(c.PublicURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil ||
			(u.EscapedPath() != "" && u.EscapedPath() != "/") || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
			return fmt.Errorf("PUBLIC_URL must be an HTTP or HTTPS origin")
		}
	}
	if !c.AuthEnabled && !c.AllowInsecurePublic && !strings.EqualFold(c.Host, "localhost") && !net.ParseIP(c.Host).IsLoopback() {
		return fmt.Errorf("AUTH=off requires a loopback HOST or ALLOW_INSECURE_PUBLIC=1")
	}
	return nil
}
