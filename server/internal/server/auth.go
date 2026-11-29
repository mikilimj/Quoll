package server

import (
	"container/heap"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

const (
	sessionCookie     = "quoll_session"
	passwordParams    = "$argon2id$v=19$m=65536,t=3,p=2$"
	dummyPasswordHash = passwordParams + "AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
)

var (
	userPattern      = regexp.MustCompile("^[A-Za-z0-9._-]{3,32}$")
	passwordEncoding = base64.RawStdEncoding
	tokenEncoding    = base64.RawURLEncoding
)

func validUsername(username string) bool {
	return userPattern.MatchString(username)
}

func validPassword(password string) bool {
	n := utf8.RuneCountInString(password)
	return n >= 10 && n <= 128
}

func newPassword() string {
	const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnopqrstuvwxyz"
	size := big.NewInt(int64(len(alphabet)))
	var password [10]byte
	for i := range password {
		index, err := rand.Int(rand.Reader, size)
		if err != nil {
			panic(err)
		}
		password[i] = alphabet[index.Int64()]
	}
	return string(password[:])
}

func hashPassword(password string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(password), salt, 3, 64*1024, 2, 32)
	return passwordParams + passwordEncoding.EncodeToString(salt) + "$" + passwordEncoding.EncodeToString(key)
}

func matchesPassword(password, encoded string) bool {
	parts, ok := strings.CutPrefix(encoded, passwordParams)
	if !ok {
		return false
	}
	saltString, keyString, ok := strings.Cut(parts, "$")
	if !ok {
		return false
	}
	salt, saltErr := passwordEncoding.DecodeString(saltString)
	key, keyErr := passwordEncoding.DecodeString(keyString)
	if saltErr != nil || keyErr != nil || len(salt) != 16 || len(key) != 32 {
		return false
	}
	computed := argon2.IDKey([]byte(password), salt, 3, 64*1024, 2, 32)
	return subtle.ConstantTimeCompare(computed, key) == 1
}

func lockHash(ctx context.Context, s *Server) bool {
	select {
	case s.hashSlots <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

func (s *Server) applyAuthMode(ctx context.Context) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var previous, passwordHash string
	if err := tx.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'auth_mode'`).Scan(&previous); err != nil {
		return "", err
	}
	if err := tx.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, adminID).Scan(&passwordHash); err != nil {
		return "", err
	}
	mode, generated := "off", ""
	if s.cfg.AuthEnabled {
		mode = "on"
		password := s.cfg.AdminPassword
		if password == "" && (previous != mode || passwordHash == "") {
			generated = newPassword()
			password = generated
		}
		if password != "" {
			changed := !matchesPassword(password, passwordHash)
			if changed {
				passwordHash = hashPassword(password)
				if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, adminID); err != nil {
					return "", err
				}
			}
			if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, pending_hash = NULL,
				pending_expires_at = NULL, updated_at = ? WHERE id = ? AND (password_hash <> ? OR pending_hash IS NOT NULL)`,
				passwordHash, s.now().UnixMilli(), adminID, passwordHash); err != nil {
				return "", err
			}
		}
	}
	if previous != mode {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions`); err != nil {
			return "", err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE settings SET value = ? WHERE key = 'auth_mode'`, mode); err != nil {
			return "", err
		}
	}
	envManaged := "0"
	if s.cfg.AuthEnabled && s.cfg.AdminPassword != "" {
		envManaged = "1"
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO settings (key, value) VALUES ('admin_env_managed', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, envManaged); err != nil {
		return "", err
	}
	return generated, tx.Commit()
}

type session struct {
	User       User   `json:"user"`
	CSRFToken  string `json:"csrfToken"`
	EnvManaged bool   `json:"envManaged"`
	tokenHash  string
	csrfHash   string
}

type sessionKey struct{}

func currentSession(r *http.Request) session {
	sess, _ := r.Context().Value(sessionKey{}).(session)
	return sess
}

func currentOwner(r *http.Request) string {
	return currentSession(r).User.ID
}

func tokenHash(token string) string {
	hashed := sha256.Sum256([]byte(token))
	return tokenEncoding.EncodeToString(hashed[:])
}

func csrfToken(token string) string {
	return tokenHash("quoll csrf " + token)
}

func (s *Server) envManaged(user User) bool {
	return user.ID == adminID && s.cfg.AdminPassword != ""
}

func (s *Server) loadSession(r *http.Request) (session, error) {
	if !s.cfg.AuthEnabled {
		return session{User: s.admin}, nil
	}
	cookie, err := r.Cookie(sessionCookie)
	if err != nil || len(cookie.Value) != tokenEncoding.EncodedLen(32) {
		return session{}, sql.ErrNoRows
	}
	sess := session{tokenHash: tokenHash(cookie.Value), CSRFToken: csrfToken(cookie.Value)}
	err = s.db.QueryRowContext(r.Context(), `SELECT u.id, u.username, u.role, s.csrf_hash
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
		sess.tokenHash, s.now().UnixMilli()).Scan(&sess.User.ID, &sess.User.Username, &sess.User.Role, &sess.csrfHash)
	sess.EnvManaged = s.envManaged(sess.User)
	return sess, err
}

func unsafeMethod(method string) bool {
	return method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
}

func (s *Server) authorize(w http.ResponseWriter, r *http.Request, next http.Handler) {
	public := r.URL.Path == "/api/config" || r.URL.Path == "/api/health" || r.URL.Path == "/api/auth/login"
	sess, err := s.loadSession(r)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		storageError(w, err)
		return
	}
	if s.cfg.AuthEnabled && !public {
		if err != nil {
			apiError(w, http.StatusUnauthorized, "unauthenticated", "Sign in to continue")
			return
		}
		if unsafeMethod(r.Method) && subtle.ConstantTimeCompare([]byte(sess.csrfHash), []byte(tokenHash(r.Header.Get("X-CSRF-Token")))) != 1 {
			apiError(w, http.StatusForbidden, "invalid_csrf", "The session CSRF token is missing or invalid")
			return
		}
	}
	next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), sessionKey{}, sess)))
}

func (s *Server) requestHTTPS(r *http.Request) bool {
	if s.cfg.PublicURL != "" {
		return strings.HasPrefix(s.cfg.PublicURL, "https://")
	}
	return r.TLS != nil || (s.trusts(peerIP(r)) && r.Header.Get("X-Forwarded-Proto") == "https")
}

func (s *Server) originAllowed(r *http.Request) bool {
	if !unsafeMethod(r.Method) || r.Header.Get("Origin") == "" {
		return true
	}
	origin := s.cfg.PublicURL
	if origin == "" {
		scheme := "http"
		if s.requestHTTPS(r) {
			scheme = "https"
		}
		origin = scheme + "://" + r.Host
	}
	expected, expectedErr := url.Parse(origin)
	given, givenErr := url.Parse(r.Header.Get("Origin"))
	return expectedErr == nil && givenErr == nil && given.User == nil && given.Path == "" &&
		!given.ForceQuery && given.RawQuery == "" && given.Fragment == "" &&
		given.Scheme == expected.Scheme && strings.EqualFold(canonicalHost(given), canonicalHost(expected))
}

func canonicalHost(u *url.URL) string {
	port := u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	return net.JoinHostPort(u.Hostname(), port)
}

func peerIP(r *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, _ := netip.ParseAddr(host)
	return ip.Unmap()
}

func (s *Server) trusts(ip netip.Addr) bool {
	for _, prefix := range s.cfg.TrustedProxies {
		if prefix.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) visitor(r *http.Request) string {
	ip := peerIP(r)
	chain := strings.Join(r.Header.Values("X-Forwarded-For"), ",")
	for chain != "" && s.trusts(ip) {
		index := strings.LastIndexByte(chain, ',') + 1
		next, err := netip.ParseAddr(strings.TrimSpace(chain[index:]))
		if err != nil {
			break
		}
		ip = next.Unmap()
		if index == 0 {
			break
		}
		chain = chain[:index-1]
	}
	return ip.String()
}

const maxRateWindows = 16_384

type rateWindow struct {
	key     string
	expires time.Time
	count   int
	index   int
}

type rateExpiry []*rateWindow

func (e rateExpiry) Len() int           { return len(e) }
func (e rateExpiry) Less(i, j int) bool { return e[i].expires.Before(e[j].expires) }
func (e rateExpiry) Swap(i, j int) {
	e[i], e[j] = e[j], e[i]
	e[i].index, e[j].index = i, j
}

func (e *rateExpiry) Push(value any) {
	window := value.(*rateWindow)
	window.index = len(*e)
	*e = append(*e, window)
}

func (e *rateExpiry) Pop() any {
	last := len(*e) - 1
	window := (*e)[last]
	(*e)[last] = nil
	*e = (*e)[:last]
	return window
}

type requestLimits struct {
	mu     sync.Mutex
	keys   map[string]*rateWindow
	expiry rateExpiry
}

func (l *requestLimits) allow(w http.ResponseWriter, key string, limit int, duration time.Duration, now time.Time) bool {
	if retry := l.take(key, limit, duration, now); retry > 0 {
		rateLimited(w, retry)
		return false
	}
	return true
}

func rateLimited(w http.ResponseWriter, retry time.Duration) {
	w.Header().Set("Retry-After", fmt.Sprint(int((retry+time.Second-1)/time.Second)))
	apiError(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again later.")
}

func (l *requestLimits) take(key string, limit int, duration time.Duration, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	if window := l.keys[key]; window != nil {
		if retry := window.expires.Sub(now); retry > 0 {
			if window.count >= limit {
				return retry
			}
			window.count++
			return 0
		}
		l.remove(window)
	}
	if len(l.keys) >= maxRateWindows {
		oldest := l.expiry[0]
		if retry := oldest.expires.Sub(now); retry > 0 {
			return retry
		}
		l.remove(oldest)
	}
	if l.keys == nil {
		l.keys = make(map[string]*rateWindow)
	}
	window := &rateWindow{key: key, expires: now.Add(duration), count: 1}
	l.keys[key] = window
	heap.Push(&l.expiry, window)
	return 0
}

func (l *requestLimits) remove(window *rateWindow) {
	delete(l.keys, window.key)
	heap.Remove(&l.expiry, window.index)
}

func (l *requestLimits) clear(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if window := l.keys[key]; window != nil {
		l.remove(window)
	}
}

type credentials struct {
	User
	master   string
	pending  sql.NullString
	expiry   sql.NullInt64
	disabled bool
}

func readCredentials(ctx context.Context, db quizReader, username string) (credentials, error) {
	var account credentials
	err := db.QueryRowContext(ctx, `SELECT id, username, role, password_hash, pending_hash, pending_expires_at, disabled
		FROM users WHERE username = ?`, username).Scan(&account.ID, &account.Username, &account.Role, &account.master, &account.pending, &account.expiry, &account.disabled)
	return account, err
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
		TimeZone string `json:"timeZone"`
	}
	if !readJSON(w, r, &input, 8192) {
		return
	}
	if input.TimeZone != "" && !(studySettings{TimeZone: input.TimeZone}).valid() {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Enter a valid IANA time zone")
		return
	}
	if !validUsername(input.Username) || !validPassword(input.Password) {
		invalidLogin(w)
		return
	}
	ctx := r.Context()
	ip, now := s.visitor(r), s.now()
	key := ip + ":" + strings.ToLower(input.Username)
	if !s.loginIPs.allow(w, ip, 40, 15*time.Minute, now) ||
		!s.loginNames.allow(w, key, 10, 15*time.Minute, now) {
		return
	}
	select {
	case s.loginSlots <- struct{}{}:
	default:
		rateLimited(w, time.Second)
		return
	}
	defer func() { <-s.loginSlots }()
	account, err := readCredentials(ctx, s.db, input.Username)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		storageError(w, err)
		return
	}
	// Keep password verification work the same for unknown and pending accounts.
	master, pending := account.master, account.pending.String
	if master == "" {
		master = dummyPasswordHash
	}
	pendingActive := account.pending.Valid && account.expiry.Int64 > s.now().UnixMilli() && !s.envManaged(account.User)
	if !pendingActive {
		pending = dummyPasswordHash
	}
	masterOK := matchesPassword(input.Password, master) && account.master != ""
	pendingOK := matchesPassword(input.Password, pending) && !masterOK && pendingActive
	if err != nil || account.disabled || (!masterOK && !pendingOK) {
		invalidLogin(w)
		return
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		storageError(w, err)
		return
	}
	defer tx.Rollback()
	fresh, err := readCredentials(ctx, tx, input.Username)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		storageError(w, err)
		return
	}
	if fresh.ID != account.ID || fresh.disabled || fresh.master != account.master ||
		(pendingOK && (fresh.pending != account.pending || fresh.expiry.Int64 <= s.now().UnixMilli())) {
		invalidLogin(w)
		return
	}
	if pendingOK {
		if err := s.replacePassword(ctx, tx, fresh.ID, fresh.pending.String); err != nil {
			storageError(w, err)
			return
		}
	}
	if input.TimeZone != "" {
		// Initialize once: another device must not replace the learner's chosen settings.
		if _, err := tx.ExecContext(ctx, `INSERT INTO study_settings (user_id, time_zone, new_limit, review_limit)
			VALUES (?, ?, 20, 200) ON CONFLICT(user_id) DO NOTHING`, fresh.ID, input.TimeZone); err != nil {
			storageError(w, err)
			return
		}
	}
	sess, cookie, err := s.createSession(r, tx, fresh.User)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		storageError(w, err)
		return
	}
	s.loginNames.clear(key)
	http.SetCookie(w, cookie)
	writeJSON(w, http.StatusOK, sess)
}

func invalidLogin(w http.ResponseWriter) {
	apiError(w, http.StatusUnauthorized, "invalid_credentials", "Incorrect username or password")
}

func (s *Server) createSession(r *http.Request, tx *sql.Tx, user User) (session, *http.Cookie, error) {
	ctx := r.Context()
	if prior := currentSession(r).tokenHash; prior != "" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, prior); err != nil {
			return session{}, nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, s.now().UnixMilli()); err != nil {
		return session{}, nil, err
	}
	data := make([]byte, 32)
	rand.Read(data)
	token := tokenEncoding.EncodeToString(data)
	sess := session{User: user, CSRFToken: csrfToken(token), EnvManaged: s.envManaged(user)}
	cookie := s.cookie(r, token, s.cfg.SessionDays*86400)
	_, err := tx.ExecContext(ctx, `INSERT INTO sessions (token_hash, user_id, csrf_hash, expires_at)
		VALUES (?, ?, ?, ?)`, tokenHash(token), user.ID, tokenHash(sess.CSRFToken), cookie.Expires.UnixMilli())
	return sess, cookie, err
}

func (s *Server) cookie(r *http.Request, value string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name: sessionCookie, Value: value, Path: "/", MaxAge: maxAge,
		Expires: s.now().Add(time.Duration(maxAge) * time.Second).UTC(), HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: s.requestHTTPS(r),
	}
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	if _, err := s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE token_hash = ?`, currentSession(r).tokenHash); err != nil {
		storageError(w, err)
		return
	}
	http.SetCookie(w, s.cookie(r, "", -1))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, currentSession(r))
}

func (s *Server) replacePassword(ctx context.Context, tx *sql.Tx, userID, passwordHash string) error {
	if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, pending_hash = NULL,
		pending_expires_at = NULL, updated_at = ? WHERE id = ?`, passwordHash, s.now().UnixMilli(), userID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
	return err
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	sess := currentSession(r)
	if sess.EnvManaged {
		apiError(w, http.StatusConflict, "env_managed", "Change ADMIN_PASSWORD on the host")
		return
	}
	var input struct {
		Current string `json:"currentPassword"`
		New     string `json:"newPassword"`
	}
	if !readJSON(w, r, &input, 8192) {
		return
	}
	if !validPassword(input.New) {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "New password must contain 10–128 characters")
		return
	}
	ctx := r.Context()
	key := "password:" + sess.User.ID
	if !s.limits.allow(w, key, 10, 15*time.Minute, s.now()) || !lockHash(ctx, s) {
		return
	}
	defer func() { <-s.hashSlots }()
	account, err := readCredentials(ctx, s.db, sess.User.Username)
	if err != nil {
		storageError(w, err)
		return
	}
	if !validPassword(input.Current) || !matchesPassword(input.Current, account.master) {
		apiError(w, http.StatusUnprocessableEntity, "invalid_current_password", "Incorrect current password")
		return
	}
	hash := hashPassword(input.New)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		storageError(w, err)
		return
	}
	defer tx.Rollback()
	var enabled int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.user_id = ? AND u.password_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
		sess.tokenHash, account.ID, account.master, s.now().UnixMilli()).Scan(&enabled)
	if errors.Is(err, sql.ErrNoRows) {
		apiError(w, http.StatusUnauthorized, "unauthenticated", "Sign in to continue")
		return
	}
	if err == nil {
		err = s.replacePassword(ctx, tx, account.ID, hash)
	}
	if err != nil {
		storageError(w, err)
		return
	}
	updated, cookie, err := s.createSession(r, tx, account.User)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		storageError(w, err)
		return
	}
	s.limits.clear(key)
	http.SetCookie(w, cookie)
	writeJSON(w, http.StatusOK, updated)
}
