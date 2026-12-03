package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const aiSettingsPath = "/api/ai/settings"
const aiGeneratePath = "/api/ai/generate"
const aiAdminPassword = "quoll-test-password"
const testAIKey = "quoll-key-do-not-disclose"

func aiLogin(t *testing.T, h http.Handler, username, password string) map[string]string {
	t.Helper()
	input, err := json.Marshal(map[string]string{"username": username, "password": password})
	if err != nil {
		t.Fatal(err)
	}
	res := request(t, h, http.MethodPost, "/api/auth/login", string(input), nil, http.StatusOK)
	var login struct {
		CSRFToken string `json:"csrfToken"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &login); err != nil || login.CSRFToken == "" || len(res.Result().Cookies()) != 1 {
		t.Fatalf("login did not return session cookies and CSRF token")
	}
	cookie := res.Result().Cookies()[0]
	return map[string]string{"Cookie": cookie.Name + "=" + cookie.Value, "X-CSRF-Token": login.CSRFToken}
}

func aiSettingsBody(baseURL, model string, sendImages bool, key *string) string {
	payload := map[string]any{"baseUrl": baseURL, "model": model, "sendImages": sendImages}
	if key != nil {
		payload["key"] = *key
	}
	body, _ := json.Marshal(payload)
	return string(body)
}

func TestAISettingsRequireSessionAndRespectCredentialOrigin(t *testing.T) {
	env := map[string]string{"AUTH": "on", "ADMIN_PASSWORD": aiAdminPassword, "DATA_DIR": t.TempDir()}
	cfg, err := EnvConfig(func(key string) string { return env[key] }, "test")
	if err != nil {
		t.Fatal(err)
	}
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	request(t, h, http.MethodGet, aiSettingsPath, "", nil, http.StatusUnauthorized)
	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	key := testAIKey
	settings := aiSettingsBody("https://api.openai.com/v1", "test-model", false, &key)

	request(t, h, http.MethodPut, aiSettingsPath, settings, map[string]string{"Cookie": admin["Cookie"]}, http.StatusForbidden)
	read := request(t, h, http.MethodGet, aiSettingsPath, "", admin, http.StatusOK)
	if !strings.Contains(read.Body.String(), `"sendImages":true`) || !strings.Contains(read.Body.String(), `"hasKey":false`) {
		t.Fatalf("unexpected default AI settings: %s", read.Body.String())
	}
	saved := request(t, h, http.MethodPut, aiSettingsPath, settings, admin, http.StatusOK)
	if !strings.Contains(saved.Body.String(), `"hasKey":true`) || strings.Contains(saved.Body.String(), testAIKey) {
		t.Fatalf("save did not redact the key or report its presence")
	}
	sameOrigin := aiSettingsBody("https://API.OPENAI.COM:443/v2", "other-model", false, nil)
	saved = request(t, h, http.MethodPut, aiSettingsPath, sameOrigin, admin, http.StatusOK)
	if !strings.Contains(saved.Body.String(), `"hasKey":true`) {
		t.Fatal("same origin update cleared the key")
	}
	otherOrigin := aiSettingsBody("https://openrouter.ai/api/v1", "other-model", false, nil)
	saved = request(t, h, http.MethodPut, aiSettingsPath, otherOrigin, admin, http.StatusOK)
	if !strings.Contains(saved.Body.String(), `"hasKey":false`) {
		t.Fatal("new origin retained the previous key")
	}
	empty := ""
	request(t, h, http.MethodPut, aiSettingsPath, settings, admin, http.StatusOK)
	saved = request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://api.openai.com/v1", "test-model", false, &empty), admin, http.StatusOK)
	if !strings.Contains(saved.Body.String(), `"hasKey":false`) {
		t.Fatal("empty key did not remove the credential")
	}
}

func TestAIProxySendsOnlyAccountSettingsAndKeepsContentTransient(t *testing.T) {
	var logs bytes.Buffer
	oldLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(oldLogger) })

	const image = "data:image/png;base64,iVBORw0KGgo="
	const prompt = "test-AI-prompt"
	const source = "test-AI-source"
	const csv = "example AI output for browser CSV preview"
	type captured struct {
		Model    string      `json:"model"`
		Messages []aiMessage `json:"messages"`
		Auth     string      `json:"-"`
	}
	seen := make(chan captured, 3)
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" || r.Host != "provider.example.com" {
			t.Errorf("unexpected provider request: %s %s %s", r.Method, r.Host, r.URL)
		}
		var call captured
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			t.Errorf("decode provider request: %v", err)
		}
		call.Auth = r.Header.Get("Authorization")
		seen <- call
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": csv}}}})
	}))
	t.Cleanup(provider.Close)
	cfg := aiTestConfig(t)
	s := start(t, cfg)
	h := s.Handler(nil)
	installTestProvider(t, s, provider, []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil)

	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	key := testAIKey
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com/v1", "admin", true, &key), admin, http.StatusOK)
	input := generationBody(t, prompt, source, []string{image})
	replied := request(t, h, http.MethodPost, aiGeneratePath, input, admin, http.StatusOK)
	var output struct{ CSV string }
	if err := json.Unmarshal(replied.Body.Bytes(), &output); err != nil || output.CSV != csv {
		t.Fatal("provider result did not reach the CSV preview")
	}
	call := <-seen
	if call.Auth != "Bearer "+testAIKey || call.Model != "admin" || len(call.Messages) != 2 {
		t.Fatal("provider did not receive the account's credential, model, and two messages")
	}
	instructions, ok := call.Messages[0].Content.(string)
	if call.Messages[0].Role != "system" || !ok || !strings.Contains(instructions, "id,type,question,option_a") {
		t.Fatal("provider call omitted the CSV instructions")
	}
	parts, ok := call.Messages[1].Content.([]any)
	if !ok || len(parts) != 2 || call.Messages[1].Role != "user" {
		t.Fatal("enabled attachment did not produce a user message with text and image parts")
	}
	message, _ := json.Marshal(parts)
	if !bytes.Contains(message, []byte(image)) || !bytes.Contains(message, []byte(prompt)) || !bytes.Contains(message, []byte(source)) {
		t.Fatal("provider did not receive the selected source material and attachment")
	}

	created := request(t, h, http.MethodPost, "/api/admin/users", `{"username":"SecondUser"}`, admin, http.StatusCreated)
	var other struct{ PendingPassword string }
	if err := json.Unmarshal(created.Body.Bytes(), &other); err != nil || other.PendingPassword == "" {
		t.Fatal("account creation omitted the pending password")
	}
	second := aiLogin(t, h, "SecondUser", other.PendingPassword)
	get := request(t, h, http.MethodGet, aiSettingsPath, "", second, http.StatusOK)
	if !strings.Contains(get.Body.String(), `"hasKey":false`) || strings.Contains(get.Body.String(), "provider.example.com") {
		t.Fatal("second account could see the first account's AI settings")
	}
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com/v1", "second", false, nil), second, http.StatusOK)
	request(t, h, http.MethodPost, aiGeneratePath, input, second, http.StatusOK)
	call = <-seen
	if call.Auth != "" || call.Model != "second" || call.Messages[1].Content != prompt+"\n\nSource material:\n"+source {
		t.Fatal("proxy used another account's key or sent an attachment despite opt-out")
	}

	backup := request(t, h, http.MethodGet, "/api/backup", "", admin, http.StatusOK)
	assertNoAIContent(t, backup.Body.Bytes(), testAIKey, prompt, source, image, csv)
	assertNoAIContent(t, logs.Bytes(), testAIKey, prompt, source, image, csv)
	for _, name := range []string{"quoll.db", "quoll.db-wal"} {
		data, err := os.ReadFile(filepath.Join(cfg.DataDir, name))
		if err != nil {
			t.Fatal(err)
		}
		assertNoAIContent(t, data, testAIKey, prompt, source, image, csv)
	}
	info, err := os.Stat(filepath.Join(cfg.DataDir, "secret.key"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("server did not protect its AI master key: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s = start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	installTestProvider(t, s, provider, []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil)
	request(t, s.Handler(nil), http.MethodPost, aiGeneratePath, input, admin, http.StatusOK)
	if call := <-seen; call.Auth != "Bearer "+testAIKey {
		t.Fatal("restarted server lost access to the encrypted API key")
	}
}

func TestAIProxyRejectsUnsafeDestinationsAndRedirects(t *testing.T) {
	for _, answer := range []string{
		"127.0.0.1", "10.12.34.56", "169.254.169.254", "168.63.129.16",
		"100.100.100.200", "::1", "::ffff:192.168.1.2", "fd00:ec2::254", "64:ff9b::a9fe:a9fe",
		"2002:7f00:1::1",
	} {
		t.Run(answer, func(t *testing.T) {
			cfg := aiTestConfig(t)
			s := start(t, cfg)
			t.Cleanup(func() { _ = s.Close() })
			h := s.Handler(nil)
			admin := aiLogin(t, h, "Admin", aiAdminPassword)
			var dials atomic.Int32
			installTestProvider(t, s, nil, []netip.Addr{netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr(answer)}, &dials)
			request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com", "model", true, nil), admin, http.StatusOK)
			request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", nil), admin, http.StatusUnprocessableEntity)
			if dials.Load() != 0 {
				t.Fatal("proxy tried dialing an address before validating all DNS answers")
			}
		})
	}

	cfg := aiTestConfig(t)
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	for _, dest := range []string{
		"http://provider.example.com", "https://provider.example.com.evil", "https://other.example.com",
		"https://127.0.0.1", "https://[::1]", "https://user:password@provider.example.com",
		"https://provider.example.com/v1?key=password", "https://provider.example.com/v1#secret",
	} {
		request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody(dest, "model", true, nil), admin, http.StatusUnprocessableEntity)
	}

	var dials atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			t.Errorf("proxy followed redirect to %s", r.URL)
		}
		http.Redirect(w, r, "https://provider.example.com/redirected", http.StatusTemporaryRedirect)
	}))
	t.Cleanup(provider.Close)
	installTestProvider(t, s, provider, []netip.Addr{netip.MustParseAddr("8.8.8.8")}, &dials)
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com", "model", true, nil), admin, http.StatusOK)
	request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", nil), admin, http.StatusBadGateway)
	if dials.Load() != 1 {
		t.Fatal("proxy did not make exactly one request to the pinned address")
	}
}

func TestAIProxyEnforcesTransferLimitsAndTimeout(t *testing.T) {
	cfg := aiTestConfig(t)
	cfg.ai.imageBytes = 1 << 20
	cfg.ai.timeout = time.Second
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	releaseResponse := make(chan struct{})
	defer close(releaseResponse)
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Errorf("consume provider request body: %v", err)
		}
		if r.URL.Path == "/timeout/chat/completions" {
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			// Keep the body open until the proxy has reported its timeout.
			<-releaseResponse
			return
		}
		_, _ = io.WriteString(w, strings.Repeat("x", 2<<20+1))
	}))
	t.Cleanup(provider.Close)
	var dials atomic.Int32
	installTestProvider(t, s, provider, []netip.Addr{netip.MustParseAddr("8.8.8.8")}, &dials)
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com/v1", "model", true, nil), admin, http.StatusOK)
	for _, payload := range []string{
		generationBody(t, strings.Repeat("ő", 8193), "", nil),
		generationBody(t, "test", strings.Repeat("x", 256<<10+1), nil),
		generationBody(t, "test", "", make([]string, 9)),
		generationBody(t, "test", "", []string{"data:image/png;base64," + base64.StdEncoding.EncodeToString(make([]byte, 1<<20+1))}),
	} {
		request(t, h, http.MethodPost, aiGeneratePath, payload, admin, http.StatusRequestEntityTooLarge)
	}
	request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", []string{"data:image/png;base64,PHN2Zz4="}), admin, http.StatusUnprocessableEntity)
	if dials.Load() != 0 {
		t.Fatal("invalid requests reached the provider")
	}
	request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", nil), admin, http.StatusTooManyRequests)

	now := s.now()
	s.now = func() time.Time { return now.Add(2 * time.Minute) }
	result := request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", nil), admin, http.StatusBadGateway)
	if !strings.Contains(result.Body.String(), `"code":"ai_response_too_large"`) {
		t.Fatalf("proxy did not enforce the provider response budget: %s", result.Body.String())
	}
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://provider.example.com/timeout", "model", true, nil), admin, http.StatusOK)
	request(t, h, http.MethodPost, aiGeneratePath, generationBody(t, "test", "", nil), admin, http.StatusGatewayTimeout)
}

func TestAIUsesEnvironmentMasterKeyAndRejectsMisconfiguration(t *testing.T) {
	dir := t.TempDir()
	env := map[string]string{
		"AUTH": "on", "ADMIN_PASSWORD": aiAdminPassword, "DATA_DIR": dir,
		"QUOLL_SECRET_KEY": base64.StdEncoding.EncodeToString(make([]byte, 32)),
		"AI_MAX_IMAGE_MB":  "1", "AI_TIMEOUT_SECONDS": "10",
	}
	getenv := func(key string) string { return env[key] }
	cfg, err := EnvConfig(getenv, "test")
	if err != nil {
		t.Fatal(err)
	}
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	if _, err := os.Stat(filepath.Join(dir, "secret.key")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("setting QUOLL_SECRET_KEY should avoid creating a secret.key file")
	}
	for key, invalid := range map[string]string{
		"QUOLL_SECRET_KEY": "malformed-secret", "AI_ALLOWED_HOSTS": "https://provider.example.com",
		"AI_MAX_IMAGE_MB": "21", "AI_TIMEOUT_SECONDS": "0",
	} {
		original := env[key]
		env[key] = invalid
		if _, err := EnvConfig(getenv, "test"); err == nil || !strings.Contains(err.Error(), key) || (key == "QUOLL_SECRET_KEY" && strings.Contains(err.Error(), invalid)) {
			t.Fatalf("invalid configuration for %s did not produce a sanitized error", key)
		}
		env[key] = original
	}
}

func aiTestConfig(t *testing.T) Config {
	t.Helper()
	env := map[string]string{"AUTH": "on", "ADMIN_PASSWORD": aiAdminPassword, "DATA_DIR": t.TempDir(),
		"AI_ALLOWED_HOSTS": "provider.example.com,127.0.0.1,::1"}
	cfg, err := EnvConfig(func(key string) string { return env[key] }, "test")
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func generationBody(t *testing.T, prompt, source string, images []string) string {
	t.Helper()
	body, err := json.Marshal(map[string]any{"prompt": prompt, "source": source, "images": images})
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func installTestProvider(t *testing.T, s *Server, provider *httptest.Server, ips []netip.Addr, dials *atomic.Int32) {
	t.Helper()
	cfg := s.cfg.ai
	cfg.defaults()
	client := newAIClient(cfg, func(_ context.Context, network, host string) ([]netip.Addr, error) {
		if network != "ip" || host != "provider.example.com." {
			t.Errorf("proxy resolved an unexpected destination: %s %s", network, host)
			return nil, errors.New("unexpected DNS lookup")
		}
		return ips, nil
	}, func(ctx context.Context, network, addr string) (net.Conn, error) {
		if dials != nil {
			dials.Add(1)
		}
		if addr != "8.8.8.8:443" || provider == nil {
			t.Errorf("proxy dialed a destination without validation: %s", addr)
			return nil, errors.New("unexpected dial")
		}
		var dialer net.Dialer
		return dialer.DialContext(ctx, network, provider.Listener.Addr().String())
	})
	if provider != nil {
		client.Transport.(*http.Transport).TLSClientConfig = provider.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	}
	s.ai.client = client
}

func assertNoAIContent(t *testing.T, data []byte, values ...string) {
	t.Helper()
	for _, value := range values {
		if bytes.Contains(data, []byte(value)) {
			t.Fatal("transient AI data was disclosed or persisted")
		}
	}
}
