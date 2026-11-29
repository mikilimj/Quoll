package server

import (
	"database/sql"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

const maxQuizBytes = 64 << 20
const maxBackupBytes = 256 << 20

func (s *Server) Handler(web fs.FS) http.Handler {
	api := http.NewServeMux()
	api.HandleFunc("/api/config", getOnly(s.config))
	api.HandleFunc("/api/health", getOnly(s.health))
	api.HandleFunc("/api/quizzes", s.quizzes)
	api.HandleFunc("/api/quizzes/{id}", s.quiz)
	api.HandleFunc("/api/backup", s.backup)
	if s.cfg.AuthEnabled {
		api.HandleFunc("/api/ai/settings", s.aiSettings)
		api.HandleFunc("/api/ai/generate", s.aiGenerate)
		api.HandleFunc("/api/auth/login", s.login)
		api.HandleFunc("/api/auth/logout", s.logout)
		api.HandleFunc("/api/auth/me", getOnly(s.me))
		api.HandleFunc("/api/auth/password", s.changePassword)
		api.HandleFunc("/api/admin/users", s.adminOnly(s.adminUsers))
		api.HandleFunc("/api/admin/users/{id}", s.adminOnly(s.adminUser))
		api.HandleFunc("/api/admin/users/{id}/reset", s.adminOnly(s.adminReset))
		api.HandleFunc("/api/progress", getOnly(s.progress))
		api.HandleFunc("/api/progress/settings", s.progressSettings)
		api.HandleFunc("/api/progress/batch", s.reviewBatch)
		api.HandleFunc("/api/progress/{quizId}/{itemId}", s.reviewOne)
	}
	api.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		apiError(w, http.StatusNotFound, "not_found", "Endpoint unavailable")
	})
	origin := http.NewCrossOriginProtection()
	if s.cfg.PublicURL != "" {
		_ = origin.AddTrustedOrigin(strings.TrimSuffix(s.cfg.PublicURL, "/"))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.securityHeaders(w, s.requestHTTPS(r))
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			if err := origin.Check(r); err != nil || !s.originAllowed(r) {
				apiError(w, http.StatusForbidden, "forbidden", "Cross-origin writes are unavailable")
				return
			}
			s.authorize(w, r, api)
			return
		}
		serveWeb(w, r, web)
	})
}

func (s *Server) securityHeaders(w http.ResponseWriter, https bool) {
	h := w.Header()
	connect := "'self'"
	if !s.cfg.AuthEnabled {
		connect += " https: http://localhost:* http://127.0.0.1:* http://[::1]:*"
	}
	h.Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src "+connect)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Permissions-Policy", "camera=(), geolocation=(), microphone=()")
	if https {
		h.Set("Strict-Transport-Security", "max-age=31536000")
	}
}

func serveWeb(w http.ResponseWriter, r *http.Request, web fs.FS) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if web == nil {
		http.Error(w, "This build has no web assets", http.StatusServiceUnavailable)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if info, err := fs.Stat(web, name); err != nil || info.IsDir() {
		if strings.HasPrefix(name, "assets/") || path.Ext(name) != "" {
			http.NotFound(w, r)
			return
		}
		name = "index.html"
	}
	w.Header().Set("Cache-Control", "no-cache")
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeFileFS(w, r, web, name)
}

func (s *Server) config(w http.ResponseWriter, r *http.Request) {
	var user *User
	if current := currentSession(r).User; current.ID != "" {
		user = &current
	}
	writeJSON(w, http.StatusOK, struct {
		Mode        string          `json:"mode"`
		AuthEnabled bool            `json:"authEnabled"`
		User        *User           `json:"user"`
		Features    map[string]bool `json:"features"`
		Version     string          `json:"version"`
	}{"server", s.cfg.AuthEnabled, user, map[string]bool{"ai": s.ai != nil}, s.cfg.Version})
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	body := map[string]string{"status": "ok", "version": s.cfg.Version, "database": "ok"}
	code := http.StatusOK
	var check int
	if err := s.db.QueryRowContext(r.Context(), "SELECT count(*) FROM schema_migrations").Scan(&check); err != nil {
		body["status"], body["database"] = "unavailable", "unavailable"
		code = http.StatusServiceUnavailable
	}
	writeJSON(w, code, body)
}

func (s *Server) quizzes(w http.ResponseWriter, r *http.Request) {
	ctx, owner := r.Context(), currentOwner(r)
	switch r.Method {
	case http.MethodGet:
		query := r.URL.Query()
		order := query.Get("sort")
		if order != "" && order != "updated" && order != "created" && order != "title" {
			apiError(w, http.StatusBadRequest, "validation_failed", "Sort must be updated, created or title")
			return
		}
		list, err := s.listQuizzes(ctx, owner, query.Get("search"), query.Get("tag"), order)
		if err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, list)
	case http.MethodPost:
		q, ok := readQuizRequest(w, r)
		if !ok {
			return
		}
		if err := insertQuiz(ctx, s.db, owner, q); err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("Location", "/api/quizzes/"+q.ID)
		sendQuiz(w, http.StatusCreated, json.RawMessage(q.data))
	default:
		methodError(w, "GET, POST")
	}
}

func (s *Server) quiz(w http.ResponseWriter, r *http.Request) {
	ctx, owner, id := r.Context(), currentOwner(r), r.PathValue("id")
	if !uuidV4.MatchString(id) {
		apiError(w, http.StatusNotFound, "not_found", "Quiz not found")
		return
	}
	ifMatch := strings.Join(r.Header.Values("If-Match"), ",")
	switch r.Method {
	case http.MethodGet:
		data, err := readQuiz(ctx, s.db, owner, id)
		if err != nil {
			storageError(w, err)
			return
		}
		sendQuiz(w, http.StatusOK, data)
	case http.MethodPut:
		q, ok := readQuizRequest(w, r)
		if !ok {
			return
		}
		if !strings.EqualFold(q.ID, id) {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Quiz ID must match the URL")
			return
		}
		if err := s.changeQuiz(ctx, owner, id, ifMatch, &q); err != nil {
			storageError(w, err)
			return
		}
		sendQuiz(w, http.StatusOK, json.RawMessage(q.data))
	case http.MethodDelete:
		if err := s.changeQuiz(ctx, owner, id, ifMatch, nil); err != nil {
			storageError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		methodError(w, "GET, PUT, DELETE")
	}
}

func (s *Server) backup(w http.ResponseWriter, r *http.Request) {
	if s.cfg.AuthEnabled {
		s.accountBackup(w, r)
		return
	}
	ctx, owner := r.Context(), currentOwner(r)
	switch r.Method {
	case http.MethodGet:
		data, err := readBackup(ctx, s.db, owner)
		if err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("ETag", data.etag())
		writeJSON(w, http.StatusOK, data)
	case http.MethodPut:
		raw, ok := readRequest(w, r, maxBackupBytes)
		if !ok {
			return
		}
		var data backup
		if err := jsonv2.Unmarshal(raw, &data, jsonv2.RejectUnknownMembers(true)); err != nil || data.Quizzes == nil {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Expected a backup with a quizzes array")
			return
		}
		replacement, err := validateBackupQuizzes(data.Quizzes)
		if err != nil {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
			return
		}
		previous, etag, err := s.restoreLibrary(ctx, owner, strings.Join(r.Header.Values("If-Match"), ","), replacement)
		if err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("ETag", etag)
		writeJSON(w, http.StatusOK, previous)
	default:
		methodError(w, "GET, PUT")
	}
}

func readQuizRequest(w http.ResponseWriter, r *http.Request) (quiz, bool) {
	raw, ok := readRequest(w, r, maxQuizBytes)
	if !ok {
		return quiz{}, false
	}
	q, err := validateQuiz(raw)
	if err != nil {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
		return quiz{}, false
	}
	return q, true
}

func readRequest(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, bool) {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		apiError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Expected application/json")
		return nil, false
	}
	var timeout time.Duration
	switch {
	case limit <= 64<<10:
		timeout = 10 * time.Second
	case limit == maxBackupBytes:
		timeout = 2 * time.Minute
	case limit == maxQuizBytes || limit == maxProgressBytes:
		timeout = time.Minute
	}
	if timeout > 0 {
		controller := http.NewResponseController(w)
		if controller.SetReadDeadline(time.Now().Add(timeout)) == nil {
			defer controller.SetReadDeadline(time.Time{})
		}
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		if _, large := errors.AsType[*http.MaxBytesError](err); large {
			apiError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Request body exceeds the size limit")
		} else {
			apiError(w, http.StatusBadRequest, "invalid_body", "Could not read the request body")
		}
		return nil, false
	}
	return raw, true
}

func readJSON(w http.ResponseWriter, r *http.Request, output any, limit int64) bool {
	raw, ok := readRequest(w, r, limit)
	if !ok {
		return false
	}
	if err := jsonv2.Unmarshal(raw, output, jsonv2.RejectUnknownMembers(true)); err != nil {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Invalid JSON request")
		return false
	}
	return true
}

func sendQuiz(w http.ResponseWriter, code int, data json.RawMessage) {
	w.Header().Set("ETag", quizETag(data))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_, _ = w.Write(data)
}

func getOnly(handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			methodError(w, "GET")
			return
		}
		handler(w, r)
	}
}

func methodError(w http.ResponseWriter, allowed string) {
	w.Header().Set("Allow", allowed)
	apiError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Method not allowed")
}

func storageError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		apiError(w, http.StatusNotFound, "not_found", "Quiz not found")
	case errors.Is(err, errQuizConflict):
		apiError(w, http.StatusConflict, "conflict", "Quiz ID already exists")
	case errors.Is(err, errStale):
		apiError(w, http.StatusPreconditionFailed, "stale_revision", "The library changed since it was loaded")
	default:
		slog.Error("SQLite request failed", "error", err)
		apiError(w, http.StatusInternalServerError, "internal_error", "The database could not complete the request")
	}
}

func apiError(w http.ResponseWriter, status int, code, message string) {
	type detail struct {
		Code    string         `json:"code"`
		Message string         `json:"message"`
		Details map[string]any `json:"details"`
	}
	writeJSON(w, status, struct {
		Error detail `json:"error"`
	}{Error: detail{code, message, map[string]any{}}})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
