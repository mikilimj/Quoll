package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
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
	priorQuizzes := make(map[string]json.RawMessage, len(previous.Quizzes))
	for _, data := range previous.Quizzes {
		var q quiz
		if err := jsonv2.Unmarshal(data, &q); err != nil {
			return backup{}, "", err
		}
		priorQuizzes[strings.ToLower(q.ID)] = data
	}
	slices.SortFunc(replacement, func(a, b quiz) int { return strings.Compare(strings.ToLower(a.ID), strings.ToLower(b.ID)) })
	current := backup{Quizzes: make([]json.RawMessage, 0, len(replacement))}
	for _, q := range replacement {
		key := strings.ToLower(q.ID)
		if data, exists := priorQuizzes[key]; exists {
			if err := updateQuiz(ctx, tx, owner, data, q); err != nil {
				return backup{}, "", err
			}
			delete(priorQuizzes, key)
		} else if err := insertQuiz(ctx, tx, owner, q); err != nil {
			return backup{}, "", err
		}
		current.Quizzes = append(current.Quizzes, json.RawMessage(q.data))
	}
	for id := range priorQuizzes {
		if _, err := tx.ExecContext(ctx, `DELETE FROM quizzes WHERE owner_id = ? AND id = ?`, owner, id); err != nil {
			return backup{}, "", err
		}
	}
	if err := tx.Commit(); err != nil {
		return backup{}, "", err
	}
	return previous, current.etag(), nil
}

func validateBackupQuizzes(records []json.RawMessage) ([]quiz, error) {
	replacement := make([]quiz, 0, len(records))
	ids := make(map[string]bool, len(records))
	for i, raw := range records {
		q, err := validateQuiz(raw)
		if err != nil {
			return nil, fmt.Errorf("quiz %d: %w", i+1, err)
		}
		key := strings.ToLower(q.ID)
		if ids[key] {
			return nil, fmt.Errorf("quiz %d has a duplicate ID", i+1)
		}
		ids[key] = true
		replacement = append(replacement, q)
	}
	return replacement, nil
}

type accountBackup struct {
	SchemaVersion int               `json:"schemaVersion"`
	Quizzes       []json.RawMessage `json:"quizzes"`
	AIPreferences *aiPreferences    `json:"aiPreferences,omitempty"`
	progressData
}

type aiPreferences struct {
	BaseURL    *string `json:"baseUrl"`
	Model      *string `json:"model"`
	SendImages *bool   `json:"sendImages"`
}

func (p aiPreferences) valid() bool {
	if p.BaseURL == nil || p.Model == nil || p.SendImages == nil || len(*p.BaseURL) > 2048 || len(*p.Model) > 256 {
		return false
	}
	if *p.BaseURL == "" {
		return true
	}
	u, err := url.Parse(*p.BaseURL)
	if err != nil || u.Opaque != "" || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || strings.Contains(*p.BaseURL, "#") {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()))
}

func readAIPreferences(ctx context.Context, tx *sql.Tx, owner string) (*aiPreferences, error) {
	baseURL, model, sendImages := "", "", true
	err := tx.QueryRowContext(ctx, `SELECT base_url, model, send_images FROM ai_settings WHERE owner_id = ?`, owner).
		Scan(&baseURL, &model, &sendImages)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return &aiPreferences{&baseURL, &model, &sendImages}, nil
}

func (b accountBackup) etag() (string, error) {
	raw, err := json.Marshal(b)
	return quizETag(raw), err
}

func readAccountBackup(ctx context.Context, tx *sql.Tx, owner string) (accountBackup, error) {
	library, err := readBackup(ctx, tx, owner)
	if err != nil {
		return accountBackup{}, err
	}
	progress, err := readProgress(ctx, tx, owner, "")
	if err != nil {
		return accountBackup{}, err
	}
	ai, err := readAIPreferences(ctx, tx, owner)
	return accountBackup{SchemaVersion: 1, Quizzes: library.Quizzes, AIPreferences: ai, progressData: progress}, err
}

type accountRestore struct {
	SchemaVersion int               `json:"schemaVersion"`
	Quizzes       []json.RawMessage `json:"quizzes"`
	Cards         []storedCard      `json:"cards"`
	Reviews       []reviewEntry     `json:"reviews"`
	Settings      studySettings     `json:"settings"`
	AIPreferences *aiPreferences    `json:"aiPreferences,omitempty"`
}

func (b *accountRestore) validate() ([]quiz, error) {
	if b.SchemaVersion != 1 || b.Quizzes == nil || b.Cards == nil || b.Reviews == nil || !b.Settings.valid() {
		return nil, errors.New("expected a version 1 backup with quizzes, cards, reviews and study settings")
	}
	if b.AIPreferences != nil && !b.AIPreferences.valid() {
		return nil, errors.New("invalid AI preferences")
	}
	quizzes, err := validateBackupQuizzes(b.Quizzes)
	if err != nil {
		return nil, err
	}
	items := make(map[string]itemAnswer)
	for _, quiz := range quizzes {
		answers, err := answerSignatures(quiz)
		if err != nil {
			return nil, err
		}
		for _, item := range answers {
			items[quiz.ID+"/"+item.id] = item
		}
	}
	seenCards := make(map[string]bool, len(b.Cards))
	for i, card := range b.Cards {
		key := card.QuizID + "/" + card.ItemID
		item, exists := items[key]
		if _, valid := card.validate(); !valid || !exists || item.signature != card.AnswerSignature || seenCards[key] {
			return nil, fmt.Errorf("invalid or duplicate card %d", i+1)
		}
		seenCards[key] = true
	}
	seenOperations := make(map[string]bool, len(b.Reviews))
	seenTimes := make(map[string]bool, len(b.Reviews))
	for i, review := range b.Reviews {
		key := review.QuizID + "/" + review.ItemID
		reviewedAt, valid := review.validate()
		instant := fmt.Sprintf("%s/%d", key, reviewedAt)
		operation := strings.ToLower(review.OperationID)
		if _, exists := items[key]; !exists || !valid || seenOperations[operation] || seenTimes[instant] {
			return nil, fmt.Errorf("invalid or duplicate review %d", i+1)
		}
		b.Reviews[i].ID = nil
		seenOperations[operation], seenTimes[instant] = true, true
	}
	return quizzes, nil
}

func (s *Server) accountBackup(w http.ResponseWriter, r *http.Request) {
	ctx, owner := r.Context(), currentOwner(r)
	switch r.Method {
	case http.MethodGet:
		tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			storageError(w, err)
			return
		}
		defer tx.Rollback()
		data, err := readAccountBackup(ctx, tx, owner)
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			storageError(w, err)
			return
		}
		etag, err := data.etag()
		if err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("ETag", etag)
		writeJSON(w, http.StatusOK, data)
	case http.MethodPut:
		var replacement accountRestore
		if !readJSON(w, r, &replacement, maxBackupBytes) {
			return
		}
		quizzes, err := replacement.validate()
		if err != nil {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
			return
		}
		ifMatch := strings.Join(r.Header.Values("If-Match"), ",")
		previous, etag, err := s.restoreAccount(ctx, owner, ifMatch, quizzes, replacement)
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

func (s *Server) restoreAccount(ctx context.Context, owner, ifMatch string, quizzes []quiz, replacement accountRestore) (accountBackup, string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return accountBackup{}, "", err
	}
	defer tx.Rollback()
	previous, err := readAccountBackup(ctx, tx, owner)
	if err != nil {
		return accountBackup{}, "", err
	}
	etag, err := previous.etag()
	if err != nil {
		return accountBackup{}, "", err
	}
	if !etagMatches(ifMatch, etag) {
		return accountBackup{}, "", errStale
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM quizzes WHERE owner_id = ?`, owner); err != nil {
		return accountBackup{}, "", err
	}
	for _, q := range quizzes {
		if err := insertQuiz(ctx, tx, owner, q); err != nil {
			return accountBackup{}, "", err
		}
	}
	for _, card := range replacement.Cards {
		last, _ := optionalInstant(card.Card.LastReview)
		if err := writeCard(ctx, tx, owner, card, last); err != nil {
			return accountBackup{}, "", err
		}
	}
	for _, review := range replacement.Reviews {
		at, _ := progressInstant(review.ReviewedAt)
		if err := writeReview(ctx, tx, owner, review, at, ""); err != nil {
			return accountBackup{}, "", err
		}
	}
	if err := saveStudySettings(ctx, tx, owner, replacement.Settings); err != nil {
		return accountBackup{}, "", err
	}
	if p := replacement.AIPreferences; p != nil {
		// Credentials retain their original provider binding and are never imported.
		if _, err := tx.ExecContext(ctx, `INSERT INTO ai_settings (owner_id, base_url, origin, model, send_images)
			VALUES (?, ?, '', ?, ?) ON CONFLICT(owner_id) DO UPDATE SET base_url = excluded.base_url,
			model = excluded.model, send_images = excluded.send_images`, owner, *p.BaseURL, *p.Model, *p.SendImages); err != nil {
			return accountBackup{}, "", err
		}
	}
	current, err := readAccountBackup(ctx, tx, owner)
	if err != nil {
		return accountBackup{}, "", err
	}
	etag, err = current.etag()
	if err != nil {
		return accountBackup{}, "", err
	}
	return previous, etag, tx.Commit()
}
