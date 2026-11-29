package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type backup struct {
	Quizzes []json.RawMessage `json:"quizzes"`
}

type backupReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readBackup(ctx context.Context, db backupReader, owner string) (backup, error) {
	rows, err := db.QueryContext(ctx, `SELECT data_json FROM quizzes WHERE owner_id = ? ORDER BY id COLLATE NOCASE`, owner)
	if err != nil {
		return backup{}, err
	}
	defer rows.Close()
	result := backup{Quizzes: []json.RawMessage{}}
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return backup{}, err
		}
		result.Quizzes = append(result.Quizzes, json.RawMessage(data))
	}
	return result, rows.Err()
}

func (b backup) etag() string {
	hash := sha256.New()
	for _, data := range b.Quizzes {
		_, _ = hash.Write(data)
		_, _ = hash.Write([]byte{'\n'})
	}
	return fmt.Sprintf(`"%x"`, hash.Sum(nil))
}

func (s *Server) restoreLibrary(ctx context.Context, owner, ifMatch string, replacement []quiz) (backup, string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return backup{}, "", err
	}
	defer tx.Rollback()
	previous, err := readBackup(ctx, tx, owner)
	if err != nil {
		return backup{}, "", err
	}
	if !etagMatches(ifMatch, previous.etag()) {
		return backup{}, "", errStale
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM quizzes WHERE owner_id = ?`, owner); err != nil {
		return backup{}, "", err
	}
	slices.SortFunc(replacement, func(a, b quiz) int { return strings.Compare(strings.ToLower(a.ID), strings.ToLower(b.ID)) })
	current := backup{Quizzes: make([]json.RawMessage, 0, len(replacement))}
	for _, q := range replacement {
		if err := insertQuiz(ctx, tx, owner, q); err != nil {
			return backup{}, "", err
		}
		current.Quizzes = append(current.Quizzes, json.RawMessage(q.data))
	}
	if err := tx.Commit(); err != nil {
		return backup{}, "", err
	}
	return previous, current.etag(), nil
}
