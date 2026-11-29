package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"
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

	cfg.AuthEnabled = true
	if other, err := Open(t.Context(), cfg); err == nil {
		_ = other.Close()
		t.Fatal("an AUTH=on request must never enable the shared library")
	}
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
	request(t, h, "PUT", "/api/backup", `{"quizzes":[`+private+`]}`, nil, http.StatusConflict)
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
