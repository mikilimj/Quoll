package server

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const sampleQuiz = `{"schemaVersion":1,"id":"d0000000-0000-4000-8000-000000000001","title":"Polish geography","tags":["maps"],"items":[{"type":"truefalse","id":"d0000000-0000-4000-8000-000000000010","question":"Warszawa is in Poland","answer":true}],"createdAt":"2026-01-01T10:00:00Z","updatedAt":"2026-01-01T10:00:00Z"}`
const sampleID = "d0000000-0000-4000-8000-000000000001"

func request(t *testing.T, h http.Handler, method, path, body string, headers map[string]string, status int) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.Code, status, res.Body.String())
	}
	return res
}

func start(t *testing.T, cfg Config) *Server {
	t.Helper()
	s, err := Open(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSharedQuizSurvivesRestart(t *testing.T) {
	cfg := Config{DataDir: t.TempDir()}
	s := start(t, cfg)
	h := s.Handler(nil)
	res := request(t, h, "POST", "/api/quizzes", sampleQuiz, nil, http.StatusCreated)
	etag := res.Header().Get("ETag")
	if etag == "" {
		t.Fatal("create did not provide an ETag")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s = start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h = s.Handler(nil)
	res = request(t, h, "GET", "/api/quizzes/"+sampleID, "", nil, http.StatusOK)
	var saved struct{ Title string }
	if err := json.Unmarshal(res.Body.Bytes(), &saved); err != nil || saved.Title != "Polish geography" || res.Header().Get("ETag") != etag {
		t.Fatalf("read saved quiz after restart: %s, ETag %q: %v", res.Body.String(), res.Header().Get("ETag"), err)
	}
	request(t, h, "GET", "/api/health", "", nil, http.StatusOK)
}

func TestSharedRoutesAndBindGuard(t *testing.T) {
	vars := map[string]string{"HOST": "0.0.0.0"}
	getenv := func(key string) string { return vars[key] }
	if _, err := EnvConfig(getenv, "v1.0.0"); err == nil || !strings.Contains(err.Error(), "ALLOW_INSECURE_PUBLIC=1") {
		t.Fatalf("public unauthenticated bind was accepted: %v", err)
	}
	vars["ALLOW_INSECURE_PUBLIC"] = "1"
	cfg, err := EnvConfig(getenv, "v1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	cfg.DataDir = t.TempDir()
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	web := fstest.MapFS{
		"index.html":         {Data: []byte("<!doctype html><title>Quoll</title>")},
		"assets/app-C0DE.js": {Data: []byte("export {}")},
	}
	h := s.Handler(web)
	res := request(t, h, "GET", "/api/config", "", nil, http.StatusOK)
	var received struct {
		Mode, Version string
		AuthEnabled   bool
		User          User
	}
	if err := json.Unmarshal(res.Body.Bytes(), &received); err != nil || received.Mode != "server" || received.AuthEnabled || received.User.Role != "admin" || received.Version != "v1.0.0" {
		t.Fatalf("unexpected runtime config: %s: %v", res.Body.String(), err)
	}
	for _, endpoint := range []string{"/api", "/api/admin/users", "/api/progress", "/api/ai/settings", "/api/auth/me", "/api/auth/login"} {
		res = request(t, h, "GET", endpoint, "", nil, http.StatusNotFound)
		if res.Header().Get("Content-Type") != "application/json" || !strings.Contains(res.Body.String(), `"code":"not_found"`) {
			t.Fatalf("inactive endpoint %s returned non-API response: %s", endpoint, res.Body.String())
		}
	}
	request(t, h, "POST", "/api/auth/login", `{}`, nil, http.StatusNotFound)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, map[string]string{"Origin": "https://unrelated.example"}, http.StatusForbidden)
	res = request(t, h, "GET", "/quiz/"+sampleID, "", nil, http.StatusOK)
	if !strings.Contains(res.Body.String(), "<title>Quoll</title>") || res.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("navigation fallback: %s", res.Body.String())
	}
	res = request(t, h, "GET", "/assets/app-C0DE.js", "", nil, http.StatusOK)
	if !strings.Contains(res.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("hashed assets must be immutable")
	}
	request(t, h, "GET", "/assets/missing.js", "", nil, http.StatusNotFound)

}

func TestAuthRequiresLoginAndKeepsLibrariesPrivate(t *testing.T) {
	dir := t.TempDir()
	cfg, err := EnvConfig(func(key string) string {
		return map[string]string{"AUTH": "on", "DATA_DIR": dir, "ADMIN_PASSWORD": "SecretAdminPass1"}[key]
	}, "dev")
	if err != nil {
		t.Fatal(err)
	}
	s := start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	res := request(t, h, "GET", "/api/config", "", nil, http.StatusOK)
	if !strings.Contains(res.Body.String(), `"user":null`) {
		t.Fatalf("signed-out config: %s", res.Body.String())
	}
	request(t, h, "GET", "/api/quizzes", "", nil, http.StatusUnauthorized)
	admin := signIn(t, h, "Admin", "SecretAdminPass1")
	request(t, h, "POST", "/api/admin/users", `{"username":"Alice"}`, map[string]string{"Cookie": admin["Cookie"]}, http.StatusForbidden)
	info := createAccount(t, h, admin, "Alice")
	alice := signIn(t, h, "alice", info.PendingPassword)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, alice, http.StatusCreated)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", admin, http.StatusNotFound)
	request(t, h, "GET", "/api/admin/users", "", alice, http.StatusForbidden)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", alice, http.StatusOK)
	request(t, h, "GET", "/api/progress?quizId="+sampleID, "", admin, http.StatusNotFound)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, admin, http.StatusCreated)
	request(t, h, "PATCH", "/api/admin/users/"+info.User.ID, `{"disabled":true}`, admin, http.StatusOK)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", alice, http.StatusUnauthorized)
	request(t, h, "PATCH", "/api/admin/users/"+info.User.ID, `{"disabled":false,"username":"Renamed.Alice"}`, admin, http.StatusOK)
	renamed := signIn(t, h, "renamed.alice", info.PendingPassword)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", renamed, http.StatusOK)
	request(t, h, "DELETE", "/api/admin/users/"+info.User.ID, "", admin, http.StatusNoContent)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", renamed, http.StatusUnauthorized)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", admin, http.StatusOK)
}

func createAccount(t *testing.T, h http.Handler, admin map[string]string, username string) pendingPassword {
	t.Helper()
	created := request(t, h, "POST", "/api/admin/users", `{"username":"`+username+`"}`, admin, http.StatusCreated)
	return readPending(t, created)
}

func readPending(t *testing.T, response *httptest.ResponseRecorder) pendingPassword {
	t.Helper()
	var info pendingPassword
	if err := json.Unmarshal(response.Body.Bytes(), &info); err != nil || len(info.PendingPassword) != 10 || info.User.ID == "" || info.ExpiresAt.IsZero() {
		t.Fatalf("missing pending password response: %v", err)
	}
	return info
}

func loginBody(t *testing.T, username, password string) string {
	t.Helper()
	body, err := json.Marshal(map[string]string{"username": username, "password": password})
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func signIn(t *testing.T, h http.Handler, username, password string) map[string]string {
	t.Helper()
	res := request(t, h, "POST", "/api/auth/login", loginBody(t, username, password), nil, http.StatusOK)
	var session struct{ CSRFToken string }
	if err := json.Unmarshal(res.Body.Bytes(), &session); err != nil || session.CSRFToken == "" {
		t.Fatalf("missing CSRF token: %v", err)
	}
	cookies := res.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != "quoll_session" || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode || cookies[0].Path != "/" {
		t.Fatal("expected the secure session cookie")
	}
	return map[string]string{"X-CSRF-Token": session.CSRFToken, "Cookie": cookies[0].Name + "=" + cookies[0].Value}
}

const testReviewOperation = `{"card":{"quizId":"d0000000-0000-4000-8000-000000000001","itemId":"d0000000-0000-4000-8000-000000000010","answerSignature":"[\"truefalse\",true]","card":{"due":"2026-07-01T10:10:00.000Z","stability":2,"difficulty":5,"elapsed_days":0,"scheduled_days":0,"reps":1,"lapses":0,"learning_steps":1,"state":"Learning","last_review":"2026-07-01T10:00:00.000Z"}},"review":{"operationId":"d0000000-0000-4000-8000-000000000011","quizId":"d0000000-0000-4000-8000-000000000001","itemId":"d0000000-0000-4000-8000-000000000010","rating":3,"source":"study","reviewedAt":"2026-07-01T10:00:00.000Z","elapsedMs":199,"stateBefore":"New","stateAfter":"Learning","dueAfter":"2026-07-01T10:10:00.000Z","scheduledDays":0},"expectedLastReviewAt":null}`

func testReviewBatch(etag, operations string) string {
	version, _ := json.Marshal(etag)
	return `{"quizId":"` + sampleID + `","version":` + string(version) + `,"operations":[` + operations + `]}`
}

func TestAccountProgressRetriesConflictsAndSynchronizes(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: "SecretAdminPass1"})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	first := signIn(t, h, "Admin", "SecretAdminPass1")
	second := signIn(t, h, "Admin", "SecretAdminPass1")
	created := request(t, h, "POST", "/api/quizzes", sampleQuiz, first, http.StatusCreated)
	op := testReviewOperation
	requestBody := func(ops string) string {
		return testReviewBatch(created.Header().Get("ETag"), ops)
	}
	request(t, h, "POST", "/api/progress/batch", requestBody(op), first, http.StatusNoContent)
	request(t, h, "POST", "/api/progress/batch", requestBody(op), second, http.StatusNoContent)
	stale := strings.Replace(op, "000000000011", "000000000012", 1)
	stale = strings.ReplaceAll(stale, "2026-07-01T10:00:00.000Z", "2026-07-01T10:01:00.000Z")
	request(t, h, "POST", "/api/progress/batch", requestBody(stale), second, http.StatusPreconditionFailed)
	request(t, h, "POST", "/api/progress/batch", requestBody(strings.Replace(op, `"elapsedMs":199`, `"elapsedMs":200`, 1)), second, http.StatusConflict)
	request(t, h, "PUT", "/api/progress/settings", `{"timeZone":"Europe/Warsaw","newLimit":null,"reviewLimit":30}`, first, http.StatusOK)
	res := request(t, h, "GET", "/api/progress?quizId="+sampleID, "", second, http.StatusOK)
	var progress struct {
		Cards, Reviews []json.RawMessage
		Settings       struct {
			TimeZone    string
			NewLimit    *int
			ReviewLimit int
		}
	}
	if err := json.Unmarshal(res.Body.Bytes(), &progress); err != nil || len(progress.Cards) != 1 || len(progress.Reviews) != 1 ||
		progress.Settings.TimeZone != "Europe/Warsaw" || progress.Settings.NewLimit != nil || progress.Settings.ReviewLimit != 30 {
		t.Fatalf("synchronized progress: %s, error %v", res.Body.String(), err)
	}
	before := request(t, h, "GET", "/api/backup", "", first, http.StatusOK)
	beforeETag := before.Header().Get("ETag")
	if beforeETag == "" || !strings.Contains(before.Body.String(), `"schemaVersion":1`) || strings.Contains(before.Body.String(), "SecretAdminPass1") {
		t.Fatal("expected an account data backup")
	}
	empty := `{"schemaVersion":1,"quizzes":[],"cards":[],"reviews":[],"settings":{"timeZone":"UTC","newLimit":20,"reviewLimit":200}}`
	change := map[string]string{"Cookie": second["Cookie"], "X-CSRF-Token": second["X-CSRF-Token"], "If-Match": beforeETag}
	replaced := request(t, h, "PUT", "/api/backup", empty, change, http.StatusOK)
	if replaced.Body.String() != before.Body.String() {
		t.Fatal("backup replacement must return the prior account data")
	}
	request(t, h, "PUT", "/api/backup", before.Body.String(), change, http.StatusPreconditionFailed)
	change["If-Match"] = replaced.Header().Get("ETag")
	restored := request(t, h, "PUT", "/api/backup", before.Body.String(), change, http.StatusOK)
	if restored.Header().Get("ETag") != beforeETag {
		t.Fatal("round trip changed the account backup")
	}
	request(t, h, "POST", "/api/progress/batch", requestBody(op), second, http.StatusNoContent)
	fresh := strings.Replace(sampleQuiz, `"answer":true`, `"answer":false`, 1)
	request(t, h, "PUT", "/api/quizzes/"+sampleID, fresh, first, http.StatusOK)
	request(t, h, "POST", "/api/progress/batch", requestBody(stale), second, http.StatusPreconditionFailed)
	res = request(t, h, "GET", "/api/progress", "", first, http.StatusOK)
	if err := json.Unmarshal(res.Body.Bytes(), &progress); err != nil || len(progress.Cards) != 0 || len(progress.Reviews) != 1 {
		t.Fatalf("editing an answer should reset its card and retain its history: %s, error %v", res.Body.String(), err)
	}
}

func TestPendingPasswordsExpireReplaceAndRotateSessions(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: "SecretAdminPass1"})
	t.Cleanup(func() { _ = s.Close() })
	now := time.Now()
	s.now = func() time.Time { return now }
	h := s.Handler(nil)
	admin := signIn(t, h, "Admin", "SecretAdminPass1")
	request(t, h, "POST", "/api/auth/password", `{"currentPassword":"SecretAdminPass1","newPassword":"DifferentPass1"}`, admin, http.StatusConflict)
	const username = "Test.User"
	user := createAccount(t, h, admin, username)
	if !user.ExpiresAt.Equal(now.Add(24 * time.Hour)) {
		t.Fatal("initial pending password needs 24 hours")
	}
	now = now.Add(24 * time.Hour)
	request(t, h, "POST", "/api/auth/login", loginBody(t, username, user.PendingPassword), nil, http.StatusUnauthorized)
	route := "/api/admin/users/" + user.User.ID + "/reset"
	initial := readPending(t, request(t, h, "POST", route, "", admin, http.StatusOK))
	one := signIn(t, h, username, initial.PendingPassword)
	pending := readPending(t, request(t, h, "POST", route, "", admin, http.StatusOK))
	quick := readPending(t, request(t, h, "POST", route+"?quick=true", "", admin, http.StatusOK))
	if !quick.ExpiresAt.Equal(now.Add(5 * time.Minute)) {
		t.Fatal("quick pending password needs five minutes")
	}
	request(t, h, "POST", "/api/auth/login", loginBody(t, username, pending.PendingPassword), nil, http.StatusUnauthorized)
	two := signIn(t, h, username, initial.PendingPassword)
	three := signIn(t, h, username, quick.PendingPassword)
	request(t, h, "GET", "/api/auth/me", "", one, http.StatusUnauthorized)
	request(t, h, "GET", "/api/auth/me", "", two, http.StatusUnauthorized)
	request(t, h, "POST", "/api/auth/login", loginBody(t, username, initial.PendingPassword), nil, http.StatusUnauthorized)
	waiting := readPending(t, request(t, h, "POST", route, "", admin, http.StatusOK))
	const changed = "ChangedUserPassword1"
	body, _ := json.Marshal(map[string]string{"currentPassword": quick.PendingPassword, "newPassword": changed})
	request(t, h, "POST", "/api/auth/password", `{"currentPassword":"IncorrectPass1","newPassword":"DifferentPass1"}`, three, http.StatusUnprocessableEntity)
	request(t, h, "GET", "/api/auth/me", "", three, http.StatusOK)
	rotation := request(t, h, "POST", "/api/auth/password", string(body), three, http.StatusOK)
	if cookies := rotation.Result().Cookies(); len(cookies) != 1 || strings.Contains(three["Cookie"], cookies[0].Value) {
		t.Fatal("password change must rotate the current session")
	}
	request(t, h, "GET", "/api/auth/me", "", three, http.StatusUnauthorized)
	request(t, h, "POST", "/api/auth/login", loginBody(t, username, waiting.PendingPassword), nil, http.StatusUnauthorized)
	four := signIn(t, h, username, changed)
	request(t, h, "POST", "/api/auth/logout", "", four, http.StatusNoContent)
	request(t, h, "GET", "/api/auth/me", "", four, http.StatusUnauthorized)
}

func TestAuthTransitionsPreserveLibrariesAndProgress(t *testing.T) {
	original := slog.Default()
	var logs bytes.Buffer
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(original) })
	extractAdminPassword := func() string {
		t.Helper()
		found := regexp.MustCompile(`Generated Admin password".* password=([A-Za-z0-9]{10})`).FindAllStringSubmatch(logs.String(), -1)
		if len(found) != 1 {
			t.Fatalf("wanted one generated Admin password, found %d", len(found))
		}
		logs.Reset()
		return found[0][1]
	}
	cfg := Config{DataDir: t.TempDir()}
	s := start(t, cfg)
	h := s.Handler(nil)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, nil, http.StatusCreated)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if logs.Len() != 0 {
		t.Fatal("shared mode must avoid generating credentials")
	}
	cfg.AuthEnabled = true
	s = start(t, cfg)
	h = s.Handler(nil)
	firstPassword := extractAdminPassword()
	admin := signIn(t, h, "Admin", firstPassword)
	adminQuiz := request(t, h, "GET", "/api/quizzes/"+sampleID, "", admin, http.StatusOK)
	request(t, h, "POST", "/api/progress/batch", testReviewBatch(adminQuiz.Header().Get("ETag"), testReviewOperation), admin, http.StatusNoContent)
	user := createAccount(t, h, admin, "Private.User")
	other := signIn(t, h, user.User.Username, user.PendingPassword)
	otherQuiz := strings.Replace(sampleQuiz, "Polish geography", "Private quiz", 1)
	private := request(t, h, "POST", "/api/quizzes", otherQuiz, other, http.StatusCreated)
	request(t, h, "POST", "/api/progress/batch", testReviewBatch(private.Header().Get("ETag"), strings.Replace(testReviewOperation, `"elapsedMs":199`, `"elapsedMs":399`, 1)), other, http.StatusNoContent)
	request(t, h, "PUT", "/api/progress/settings", `{"timeZone":"Europe/Warsaw","newLimit":1,"reviewLimit":2}`, other, http.StatusOK)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	logs.Reset()
	cfg.AuthEnabled = false
	s = start(t, cfg)
	h = s.Handler(nil)
	request(t, h, "GET", "/api/progress", "", admin, http.StatusNotFound)
	shared := request(t, h, "GET", "/api/backup", "", nil, http.StatusOK)
	if strings.Contains(shared.Body.String(), "Private quiz") || strings.Contains(shared.Body.String(), `"reviews"`) ||
		!strings.Contains(shared.Body.String(), "Polish geography") {
		t.Fatal("shared backup exposed private account data")
	}
	request(t, h, "PUT", "/api/backup", shared.Body.String(), map[string]string{"If-Match": shared.Header().Get("ETag")}, http.StatusOK)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	cfg.AuthEnabled = true
	s = start(t, cfg)
	h = s.Handler(nil)
	secondPassword := extractAdminPassword()
	if firstPassword == secondPassword {
		t.Fatal("auth transitions must generate a fresh Admin master")
	}
	request(t, h, "GET", "/api/quizzes", "", admin, http.StatusUnauthorized)
	request(t, h, "GET", "/api/quizzes", "", other, http.StatusUnauthorized)
	request(t, h, "POST", "/api/auth/login", loginBody(t, "Admin", firstPassword), nil, http.StatusUnauthorized)
	admin = signIn(t, h, "Admin", secondPassword)
	other = signIn(t, h, user.User.Username, user.PendingPassword)
	adminProgress := request(t, h, "GET", "/api/progress", "", admin, http.StatusOK)
	otherBackup := request(t, h, "GET", "/api/backup", "", other, http.StatusOK)
	if !strings.Contains(adminProgress.Body.String(), `"elapsedMs":199`) || strings.Contains(adminProgress.Body.String(), `"elapsedMs":399`) ||
		!strings.Contains(otherBackup.Body.String(), `"elapsedMs":399`) || !strings.Contains(otherBackup.Body.String(), `"timeZone":"Europe/Warsaw"`) ||
		!strings.Contains(otherBackup.Body.String(), "Private quiz") || strings.Contains(otherBackup.Body.String(), "Polish geography") {
		t.Fatal("account data or progress was lost or crossed accounts during auth transitions")
	}
	recovered, expiry, err := ResetUserPassword(t.Context(), cfg, "Admin", true)
	if err != nil || len(recovered) != 10 || time.Until(expiry) < 4*time.Minute || time.Until(expiry) > 5*time.Minute {
		t.Fatalf("host-shell recovery failed: %v", err)
	}
	signIn(t, h, "Admin", recovered)
	request(t, h, "GET", "/api/quizzes", "", admin, http.StatusUnauthorized)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = start(t, cfg)
	h = s.Handler(nil)
	if logs.Len() != 0 {
		t.Fatal("an ordinary restart must preserve the existing Admin password")
	}
	signIn(t, h, "Admin", recovered)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	cfg.AdminPassword = "ConfiguredMaster1"
	s = start(t, cfg)
	t.Cleanup(func() { _ = s.Close() })
	h = s.Handler(nil)
	request(t, h, "POST", "/api/auth/login", loginBody(t, "Admin", recovered), nil, http.StatusUnauthorized)
	signIn(t, h, "Admin", cfg.AdminPassword)
	cfg.AdminPassword = ""
	if _, _, err := ResetUserPassword(t.Context(), cfg, "Admin", false); err == nil || !strings.Contains(err.Error(), "ADMIN_PASSWORD") {
		t.Fatalf("host-shell recovery must respect the live env-managed account: %v", err)
	}
}

func TestAuthenticationOriginAndProxyRateLimit(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: "SecretAdminPass1",
		PublicURL: "https://quoll.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	body := loginBody(t, "Admin", "SecretAdminPass1")
	request(t, h, "POST", "/api/auth/login", body, map[string]string{"Origin": "http://quoll.example"}, http.StatusForbidden)
	res := request(t, h, "POST", "/api/auth/login", body, map[string]string{"Origin": "https://quoll.example"}, http.StatusOK)
	if res.Header().Get("Strict-Transport-Security") == "" || !res.Result().Cookies()[0].Secure {
		t.Fatal("configured public HTTPS must set HSTS and Secure cookies behind a proxy")
	}
	attempt := func(peer, client, username string) int {
		r := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(loginBody(t, username, "IncorrectPass1")))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Forwarded-For", client)
		r.RemoteAddr = peer
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for i := range 10 {
		if status := attempt("198.51.100.2:1234", "203.0.113."+strconv.Itoa(i+10), "UnknownUser"); status != http.StatusUnauthorized {
			t.Fatalf("invalid login attempt %d returned %d", i, status)
		}
	}
	if status := attempt("198.51.100.2:9876", "203.0.113.2", "UnknownUser"); status != http.StatusTooManyRequests {
		t.Fatal("an untrusted client evaded login throttling by setting X-Forwarded-For")
	}
	if status := attempt("10.0.0.3:9876", "203.0.113.2, 198.51.100.2", "UnknownUser"); status != http.StatusTooManyRequests {
		t.Fatal("a trusted proxy must attribute the request to the nearest untrusted client in the chain")
	}
	if status := attempt("10.0.0.3:9876", "203.0.113.2", "UnknownUser"); status != http.StatusUnauthorized {
		t.Fatal("a trusted proxy must preserve the real client's separate rate limit")
	}
	for range 28 {
		if status := attempt("198.51.100.2:9876", "", "UnknownUser"); status != http.StatusTooManyRequests {
			t.Fatalf("expected the existing username to remain blocked, got %d", status)
		}
	}
	if status := attempt("198.51.100.2:9876", "", "DifferentUser"); status != http.StatusTooManyRequests {
		t.Fatalf("changing usernames evaded the per-IP limit, got %d", status)
	}
}

func TestLoginRateWindowCapacityDoesNotBlockAuthenticatedWork(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: "SecretAdminPass1"})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	admin := signIn(t, h, "Admin", "SecretAdminPass1")
	now := time.Now()
	s.now = func() time.Time { return now }
	for i := range maxRateWindows {
		expiry := 15 * time.Minute
		if i == maxRateWindows-1 {
			expiry = time.Minute
		}
		if retry := s.loginNames.take(strconv.Itoa(i), 10, expiry, now); retry != 0 {
			t.Fatalf("login table filled early: %v", retry)
		}
	}
	login := loginBody(t, "Admin", "SecretAdminPass1")
	blocked := request(t, h, "POST", "/api/auth/login", login, nil, http.StatusTooManyRequests)
	if retry := blocked.Header().Get("Retry-After"); retry != "60" {
		t.Fatalf("expected the next available login slot in 60 seconds, got %s", retry)
	}
	request(t, h, "POST", "/api/admin/users", `{"username":"StillAllowed"}`, admin, http.StatusCreated)
	now = now.Add(time.Minute)
	request(t, h, "POST", "/api/auth/login", login, nil, http.StatusOK)
}

func TestSharedEditsAreValidatedAndConditional(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir()})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	const path = "/api/quizzes/" + sampleID
	for _, invalid := range []string{
		strings.Replace(sampleQuiz, `"answer":true`, `"answer":null`, 1),
		strings.Replace(sampleQuiz, `"answer":true`, `"answer":true,"back":"unexpected"`, 1),
		strings.Replace(sampleQuiz, `"answer":true`, `"answer":true,"imageUrl":"http://example.com"`, 1),
		strings.Replace(sampleQuiz, `"answer":true`, `"answer":true,"explanation":null`, 1),
		strings.Replace(sampleQuiz, `"tags":["maps"]`, `"tags":["maps","maps"]`, 1),
		strings.Replace(sampleQuiz, `"title":"Polish geography"`, `"Title":"Polish geography"`, 1),
		strings.Replace(sampleQuiz, `2026-01-01T10:00:00Z`, `2026-06-31T10:00:00Z`, 1),
	} {
		request(t, h, "POST", "/api/quizzes", invalid, nil, http.StatusUnprocessableEntity)
	}
	request(t, h, "GET", path, "", nil, http.StatusNotFound)
	created := request(t, h, "POST", "/api/quizzes", sampleQuiz, nil, http.StatusCreated)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, nil, http.StatusConflict)
	fresh := strings.Replace(sampleQuiz, "Polish geography", "Łódź geography", 1)
	before := map[string]string{"If-Match": created.Header().Get("ETag")}
	changed := request(t, h, "PUT", path, fresh, before, http.StatusOK)
	if changed.Header().Get("ETag") == before["If-Match"] {
		t.Fatal("edits with the same timestamp need distinct ETags")
	}
	request(t, h, "PUT", path, sampleQuiz, before, http.StatusPreconditionFailed)
	request(t, h, "DELETE", path, "", before, http.StatusPreconditionFailed)
	filtered := request(t, h, "GET", "/api/quizzes?search=%C5%82%C3%B3d%C5%BA&tag=maps&sort=title", "", nil, http.StatusOK)
	var list []quizMetadata
	if err := json.Unmarshal(filtered.Body.Bytes(), &list); err != nil || len(list) != 1 || list[0].ItemCount != 1 || list[0].Title != "Łódź geography" {
		t.Fatalf("shared metadata filter: %s: %v", filtered.Body.String(), err)
	}
	request(t, h, "DELETE", path, "", map[string]string{"If-Match": changed.Header().Get("ETag")}, http.StatusNoContent)
	request(t, h, "GET", path, "", nil, http.StatusNotFound)
}

func TestLibraryReplacementIsAtomicAndOwnerScoped(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir()})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	request(t, h, "POST", "/api/quizzes", sampleQuiz, nil, http.StatusCreated)
	const privateID = "d0000000-0000-4000-8000-000000000002"
	const ownerID = "d0000000-0000-4000-8000-000000000003"
	if _, err := s.db.ExecContext(t.Context(), `INSERT INTO users (id, username, created_at, updated_at) VALUES (?, 'private', 0, 0)`, ownerID); err != nil {
		t.Fatal(err)
	}
	private := strings.ReplaceAll(sampleQuiz, sampleID, privateID)
	q, err := validateQuiz([]byte(private))
	if err != nil {
		t.Fatal(err)
	}
	if err := insertQuiz(t.Context(), s.db, ownerID, q); err != nil {
		t.Fatal(err)
	}
	request(t, h, "GET", "/api/quizzes/"+privateID, "", nil, http.StatusNotFound)
	request(t, h, "PUT", "/api/quizzes/"+privateID, private, nil, http.StatusNotFound)
	request(t, h, "DELETE", "/api/quizzes/"+privateID, "", nil, http.StatusNotFound)
	before := request(t, h, "GET", "/api/backup", "", nil, http.StatusOK)
	beforeETag := before.Header().Get("ETag")
	if beforeETag == "" || !strings.Contains(before.Body.String(), sampleID) || strings.Contains(before.Body.String(), privateID) {
		t.Fatalf("owner-scoped backup: %s", before.Body.String())
	}
	request(t, h, "PUT", "/api/backup", `{"quizzes":[`+private+`,`+private+`]}`, nil, http.StatusUnprocessableEntity)
	unchanged := request(t, h, "GET", "/api/backup", "", nil, http.StatusOK)
	if unchanged.Header().Get("ETag") != beforeETag {
		t.Fatal("a failed restore discarded an existing quiz")
	}
	previous := request(t, h, "PUT", "/api/backup", `{"quizzes":[]}`, map[string]string{"If-Match": beforeETag}, http.StatusOK)
	current := request(t, h, "GET", "/api/backup", "", nil, http.StatusOK)
	if previous.Body.String() != before.Body.String() || previous.Header().Get("ETag") != current.Header().Get("ETag") || strings.TrimSpace(current.Body.String()) != `{"quizzes":[]}` {
		t.Fatalf("replacement did not return prior library and current ETag: %q, %q", previous.Body.String(), current.Body.String())
	}
	request(t, h, "PUT", "/api/backup", previous.Body.String(), map[string]string{"If-Match": beforeETag}, http.StatusPreconditionFailed)
	request(t, h, "PUT", "/api/backup", previous.Body.String(), map[string]string{"If-Match": current.Header().Get("ETag")}, http.StatusOK)
	request(t, h, "GET", "/api/quizzes/"+sampleID, "", nil, http.StatusOK)
	if _, err := readQuiz(t.Context(), s.db, ownerID, privateID); err != nil {
		t.Fatalf("restore changed the private library: %v", err)
	}
}

func TestCanonicalQuizFixtureIsAccepted(t *testing.T) {
	data, err := os.ReadFile("../../../shared/examples/quoll-example.json")
	if err != nil {
		t.Fatal(err)
	}
	s := start(t, Config{DataDir: t.TempDir()})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	created := request(t, h, "POST", "/api/quizzes", string(data), nil, http.StatusCreated)
	var q struct {
		Items []struct{ Type string }
	}
	if err := json.Unmarshal(created.Body.Bytes(), &q); err != nil || len(q.Items) != 5 {
		t.Fatalf("create shared example quiz: %s: %v", created.Body.String(), err)
	}
	for i, want := range []string{"single", "multi", "truefalse", "fill", "flashcard"} {
		if q.Items[i].Type != want {
			t.Fatalf("item %d type = %q, want %q", i, q.Items[i].Type, want)
		}
	}
}
