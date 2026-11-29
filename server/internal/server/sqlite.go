package server

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

const adminID = "00000000-0000-4000-8000-000000000001"

type User struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Role     string `json:"role"`
}

type Server struct {
	ai                           *aiProxy
	cfg                          Config
	db                           *sql.DB
	admin                        User
	now                          func() time.Time
	hashSlots, loginSlots        chan struct{}
	limits, loginIPs, loginNames requestLimits
}

func Open(ctx context.Context, cfg Config) (*Server, error) {
	cfg.defaults()
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}
	db, err := openDatabase(cfg.DataDir, false)
	if err != nil {
		return nil, err
	}
	if err := migrate(ctx, db, cfg.AdminUser); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize SQLite: %w", err)
	}
	s := &Server{cfg: cfg, db: db, admin: User{ID: adminID, Username: cfg.AdminUser, Role: "admin"},
		now: time.Now, hashSlots: make(chan struct{}, 2), loginSlots: make(chan struct{}, 2)}
	if cfg.AuthEnabled {
		s.ai, err = newAIProxy(cfg.DataDir, cfg.ai)
		if err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("initialize AI credential storage: %w", err)
		}
	}
	password, err := s.applyAuthMode(ctx)
	if err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize authentication: %w", err)
	}
	if password != "" {
		slog.Info("Generated Admin password", "username", s.admin.Username, "password", password)
	}
	return s, nil
}

func openDatabase(dataDir string, existing bool) (*sql.DB, error) {
	path, err := filepath.Abs(filepath.Join(dataDir, "quoll.db"))
	if err != nil {
		return nil, err
	}
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	dsn := url.URL{Scheme: "file", Path: path, RawQuery: "_pragma=foreign_keys(ON)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_txlock=immediate"}
	if existing {
		dsn.RawQuery += "&mode=rw"
	}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

func migrate(ctx context.Context, db *sql.DB, username string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`); err != nil {
		return err
	}
	files, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	for _, name := range files {
		prefix, _, _ := strings.Cut(filepath.Base(name), "_")
		version, err := strconv.Atoi(prefix)
		if err != nil {
			return fmt.Errorf("invalid migration filename %s: %w", name, err)
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?) ON CONFLICT(version) DO NOTHING`, version, now)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			continue
		}
		sql, err := migrations.ReadFile(name)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, string(sql)); err != nil {
			return fmt.Errorf("migration %s: %w", name, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO users (id, username, role, created_at, updated_at) VALUES (?, ?, 'admin', ?, ?)
		ON CONFLICT(id) DO UPDATE SET username = excluded.username, updated_at = excluded.updated_at
		WHERE users.username <> excluded.username COLLATE BINARY`, adminID, username, now, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO settings (key, value) VALUES ('auth_mode', 'off') ON CONFLICT(key) DO NOTHING`); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Server) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := s.db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
	return errors.Join(err, s.db.Close())
}
