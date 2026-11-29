package server

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
)

var (
	errEnvAdmin         = errors.New("change ADMIN_PASSWORD on the host")
	errUsernameConflict = errors.New("username already exists")
)

type managedUser struct {
	User
	Disabled   bool `json:"disabled"`
	EnvManaged bool `json:"envManaged"`
}

type pendingPassword struct {
	User            managedUser `json:"user"`
	PendingPassword string      `json:"pendingPassword"`
	ExpiresAt       time.Time   `json:"expiresAt"`
}

func (s *Server) readManagedUser(ctx context.Context, db quizReader, id string) (managedUser, error) {
	var user managedUser
	err := db.QueryRowContext(ctx, `SELECT id, username, role, disabled FROM users WHERE id = ?`, id).
		Scan(&user.ID, &user.Username, &user.Role, &user.Disabled)
	user.EnvManaged = s.envManaged(user.User)
	return user, err
}

func (s *Server) adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if currentSession(r).User.Role != "admin" {
			apiError(w, http.StatusForbidden, "forbidden", "Admin access is required")
			return
		}
		next(w, r)
	}
}

func (s *Server) adminUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	switch r.Method {
	case http.MethodGet:
		rows, err := s.db.QueryContext(ctx, `SELECT id, username, role, disabled FROM users
			ORDER BY role, username COLLATE NOCASE`)
		if err != nil {
			storageError(w, err)
			return
		}
		defer rows.Close()
		users := []managedUser{}
		for rows.Next() {
			var user managedUser
			if err := rows.Scan(&user.ID, &user.Username, &user.Role, &user.Disabled); err != nil {
				storageError(w, err)
				return
			}
			user.EnvManaged = s.envManaged(user.User)
			users = append(users, user)
		}
		if err := rows.Err(); err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, users)
	case http.MethodPost:
		var input struct {
			Username string `json:"username"`
		}
		if !readJSON(w, r, &input, 8192) {
			return
		}
		if !validUsername(input.Username) {
			usernameError(w)
			return
		}
		if !s.limitReset(w, r) || !lockHash(ctx, s) {
			return
		}
		defer func() { <-s.hashSlots }()
		now := s.now()
		user := managedUser{User: User{ID: uuid.NewString(), Username: input.Username, Role: "user"}}
		created := pendingPassword{User: user, PendingPassword: newPassword(), ExpiresAt: now.Add(24 * time.Hour).UTC()}
		result, err := s.db.ExecContext(ctx, `INSERT INTO users (id, username, role, pending_hash, pending_expires_at, created_at, updated_at)
			VALUES (?, ?, 'user', ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING`,
			user.ID, user.Username, hashPassword(created.PendingPassword), created.ExpiresAt.UnixMilli(), now.UnixMilli(), now.UnixMilli())
		if err == nil {
			var affected int64
			affected, err = result.RowsAffected()
			if err == nil && affected == 0 {
				err = errUsernameConflict
			}
		}
		if err != nil {
			adminError(w, err)
			return
		}
		logPending(created)
		w.Header().Set("Location", "/api/admin/users/"+user.ID)
		writeJSON(w, http.StatusCreated, created)
	default:
		methodError(w, "GET, POST")
	}
}

func (s *Server) adminUser(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !uuidV4.MatchString(id) {
		adminError(w, sql.ErrNoRows)
		return
	}
	ctx := r.Context()
	switch r.Method {
	case http.MethodPatch:
		var input struct {
			Username *string `json:"username"`
			Disabled *bool   `json:"disabled"`
		}
		if !readJSON(w, r, &input, 8192) {
			return
		}
		if input.Username == nil && input.Disabled == nil {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Specify a username or account status")
			return
		}
		if input.Username != nil && !validUsername(*input.Username) {
			usernameError(w)
			return
		}
		user, err := s.updateManagedUser(ctx, id, input.Username, input.Disabled)
		if err != nil {
			adminError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, user)
	case http.MethodDelete:
		user, err := s.readManagedUser(ctx, s.db, id)
		if err != nil {
			adminError(w, err)
			return
		}
		if user.Role == "admin" {
			apiError(w, http.StatusConflict, "protected_admin", "The built-in Admin cannot be deleted")
			return
		}
		if _, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ? AND role = 'user'`, id); err != nil {
			storageError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		methodError(w, "PATCH, DELETE")
	}
}

var errProtectedAdmin = errors.New("the built-in Admin username is set through ADMIN_USER and the account cannot be disabled")

func (s *Server) updateManagedUser(ctx context.Context, id string, username *string, disabled *bool) (managedUser, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return managedUser{}, err
	}
	defer tx.Rollback()
	user, err := s.readManagedUser(ctx, tx, id)
	if err != nil {
		return managedUser{}, err
	}
	if user.EnvManaged {
		return managedUser{}, errEnvAdmin
	}
	if user.Role == "admin" {
		return managedUser{}, errProtectedAdmin
	}
	if username != nil {
		var duplicate int
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE username = ? AND id <> ?)`,
			*username, user.ID).Scan(&duplicate); err != nil {
			return managedUser{}, err
		}
		if duplicate != 0 {
			return managedUser{}, errUsernameConflict
		}
		user.Username = *username
	}
	if disabled != nil {
		user.Disabled = *disabled
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET username = ?, disabled = ?, updated_at = ? WHERE id = ?`,
		user.Username, user.Disabled, s.now().UnixMilli(), user.ID); err != nil {
		return managedUser{}, err
	}
	if user.Disabled {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, user.ID); err != nil {
			return managedUser{}, err
		}
	}
	return user, tx.Commit()
}

func (s *Server) adminReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	id, quick := r.PathValue("id"), r.URL.Query().Get("quick")
	if !uuidV4.MatchString(id) {
		adminError(w, sql.ErrNoRows)
		return
	}
	if quick != "" && quick != "true" && quick != "false" {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Quick reset must be true or false")
		return
	}
	user, err := s.readManagedUser(r.Context(), s.db, id)
	if err != nil {
		adminError(w, err)
		return
	}
	if !s.limitReset(w, r) || !lockHash(r.Context(), s) {
		return
	}
	defer func() { <-s.hashSlots }()
	result, err := s.resetPassword(r.Context(), user, quick == "true")
	if err != nil {
		adminError(w, err)
		return
	}
	logPending(result)
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) limitReset(w http.ResponseWriter, r *http.Request) bool {
	return s.limits.allow(w, "admin:"+currentOwner(r), 12, time.Minute, s.now())
}

func (s *Server) resetPassword(ctx context.Context, user managedUser, quick bool) (pendingPassword, error) {
	if user.EnvManaged {
		return pendingPassword{}, errEnvAdmin
	}
	duration := 24 * time.Hour
	if quick || user.Role == "admin" {
		duration = 5 * time.Minute
	}
	password := newPassword()
	hash := hashPassword(password)
	now := s.now()
	reset := pendingPassword{User: user, PendingPassword: password, ExpiresAt: now.Add(duration).UTC()}
	err := s.db.QueryRowContext(ctx, `UPDATE users SET pending_hash = ?, pending_expires_at = ?, updated_at = ?
		WHERE id = ? AND (role <> 'admin' OR NOT EXISTS
			(SELECT 1 FROM settings WHERE key = 'admin_env_managed' AND value = '1'))
		RETURNING username, disabled`, hash, reset.ExpiresAt.UnixMilli(), now.UnixMilli(), user.ID).
		Scan(&reset.User.Username, &reset.User.Disabled)
	if errors.Is(err, sql.ErrNoRows) && user.Role == "admin" {
		return pendingPassword{}, errEnvAdmin
	}
	return reset, err
}

// ResetUserPassword creates a pending password using the existing database.
func ResetUserPassword(ctx context.Context, cfg Config, username string, quick bool) (string, time.Time, error) {
	cfg.defaults()
	if !cfg.AuthEnabled {
		return "", time.Time{}, errors.New("admin-reset requires AUTH=on")
	}
	if username == "" {
		username = cfg.AdminUser
	}
	if !validUsername(username) {
		return "", time.Time{}, errors.New("invalid username")
	}
	db, err := openDatabase(cfg.DataDir, true)
	if err != nil {
		return "", time.Time{}, err
	}
	defer db.Close()
	var mode, managed string
	if err := db.QueryRowContext(ctx, `SELECT value,
		COALESCE((SELECT value FROM settings WHERE key = 'admin_env_managed'), '0') FROM settings WHERE key = 'auth_mode'`).
		Scan(&mode, &managed); err != nil {
		return "", time.Time{}, err
	}
	if mode != "on" {
		return "", time.Time{}, errors.New("start Quoll with AUTH=on before resetting a password")
	}
	account, err := readCredentials(ctx, db, username)
	if errors.Is(err, sql.ErrNoRows) {
		return "", time.Time{}, errors.New("user not found")
	}
	if err != nil {
		return "", time.Time{}, err
	}
	s := &Server{cfg: cfg, db: db, now: time.Now}
	user := managedUser{User: account.User, Disabled: account.disabled,
		EnvManaged: s.envManaged(account.User) || (account.Role == "admin" && managed == "1")}
	reset, err := s.resetPassword(ctx, user, quick)
	return reset.PendingPassword, reset.ExpiresAt, err
}

func logPending(p pendingPassword) {
	slog.Info("Generated pending password", "username", p.User.Username, "password", p.PendingPassword, "expires_at", p.ExpiresAt)
}

func usernameError(w http.ResponseWriter) {
	apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Username must contain 3–32 ASCII letters, digits, periods, underscores or hyphens")
}

func adminError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		apiError(w, http.StatusNotFound, "not_found", "User not found")
	case errors.Is(err, errEnvAdmin):
		apiError(w, http.StatusConflict, "env_managed", "Change ADMIN_PASSWORD on the host")
	case errors.Is(err, errProtectedAdmin):
		apiError(w, http.StatusConflict, "protected_admin", "The built-in Admin username is set through ADMIN_USER and the account cannot be disabled")
	case errors.Is(err, errUsernameConflict):
		apiError(w, http.StatusConflict, "username_exists", "Username already exists")
	default:
		storageError(w, err)
	}
}
