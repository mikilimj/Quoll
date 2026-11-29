package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"slices"
	"strings"
)

var errQuizConflict = errors.New("quiz ID already exists")
var errStale = errors.New("the library changed since it was loaded")

type quizMetadata struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Tags        []string `json:"tags"`
	CreatedAt   string   `json:"createdAt"`
	UpdatedAt   string   `json:"updatedAt"`
	ItemCount   int      `json:"itemCount"`
}

func (s *Server) listQuizzes(ctx context.Context, owner, search, tag, order string) ([]quizMetadata, error) {
	sort := "updated_at DESC, id"
	if order == "created" {
		sort = "created_at DESC, id"
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, title, description, tags_json, json_extract(data_json, '$.createdAt'),
		json_extract(data_json, '$.updatedAt'), json_array_length(data_json, '$.items') FROM quizzes WHERE owner_id = ? ORDER BY `+sort, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	matches := func(value string) bool { return strings.Contains(strings.ToLower(value), search) }
	result := []quizMetadata{}
	search = strings.ToLower(strings.TrimSpace(search))
	for rows.Next() {
		var item quizMetadata
		var tags string
		if err := rows.Scan(&item.ID, &item.Title, &item.Description, &tags, &item.CreatedAt, &item.UpdatedAt, &item.ItemCount); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(tags), &item.Tags); err != nil {
			return nil, err
		}
		if (tag == "" || slices.Contains(item.Tags, tag)) && (matches(item.Title) || matches(item.Description) || slices.ContainsFunc(item.Tags, matches)) {
			result = append(result, item)
		}
	}
	if order == "title" {
		slices.SortFunc(result, func(a, b quizMetadata) int {
			if cmp := strings.Compare(strings.ToLower(a.Title), strings.ToLower(b.Title)); cmp != 0 {
				return cmp
			}
			return strings.Compare(a.ID, b.ID)
		})
	}
	return result, rows.Err()
}

type quizReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func readQuiz(ctx context.Context, db quizReader, owner, id string) (json.RawMessage, error) {
	var data string
	err := db.QueryRowContext(ctx, `SELECT data_json FROM quizzes WHERE owner_id = ? AND id = ?`, owner, id).Scan(&data)
	return json.RawMessage(data), err
}

type quizWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func insertQuiz(ctx context.Context, db quizWriter, owner string, q quiz) error {
	tags, err := json.Marshal(q.Tags)
	if err != nil {
		return err
	}
	result, err := db.ExecContext(ctx, `INSERT INTO quizzes (id, owner_id, title, description, tags_json, data_json, schema_version, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, id) DO NOTHING`, q.ID, owner, q.Title, q.description, string(tags), string(q.data), q.SchemaVersion, q.createdAt.UnixMilli(), q.updatedAt.UnixMilli())
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err == nil && affected == 0 {
		return errQuizConflict
	}
	return err
}

func (s *Server) changeQuiz(ctx context.Context, owner, id, ifMatch string, replacement *quiz) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	data, err := readQuiz(ctx, tx, owner, id)
	if err != nil {
		return err
	}
	if !etagMatches(ifMatch, quizETag(data)) {
		return errStale
	}
	if replacement == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM quizzes WHERE owner_id = ? AND id = ?`, owner, id)
	} else {
		err = updateQuiz(ctx, tx, owner, data, *replacement)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func updateQuiz(ctx context.Context, tx *sql.Tx, owner string, data json.RawMessage, q quiz) error {
	if string(data) == string(q.data) {
		return nil
	}
	var previous quiz
	if err := jsonv2.Unmarshal(data, &previous); err != nil {
		return err
	}
	if err := reconcileAnswers(ctx, tx, owner, previous, q); err != nil {
		return err
	}
	tags, err := json.Marshal(q.Tags)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE quizzes SET id = ?, title = ?, description = ?, tags_json = ?, data_json = ?, schema_version = ?, created_at = ?, updated_at = ?
		WHERE owner_id = ? AND id = ?`, q.ID, q.Title, q.description, string(tags), string(q.data), q.SchemaVersion, q.createdAt.UnixMilli(), q.updatedAt.UnixMilli(), owner, previous.ID)
	return err
}

func quizETag(data []byte) string {
	return fmt.Sprintf(`"%x"`, sha256.Sum256(data))
}

func etagMatches(precondition, current string) bool {
	if precondition == "" {
		return true
	}
	for _, token := range strings.Split(precondition, ",") {
		if token = strings.TrimSpace(token); token == "*" || token == current {
			return true
		}
	}
	return false
}
