package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	_ "time/tzdata"
)

const maxJSInteger = int64(1<<53 - 1)
const maxProgressBytes = 64 << 20

var (
	errProgressConflict = errors.New("review operation ID was already used")
	errProgressInput    = errors.New("invalid progress")
)

type studySettings struct {
	TimeZone    string `json:"timeZone"`
	NewLimit    *int64 `json:"newLimit"`
	ReviewLimit *int64 `json:"reviewLimit"`
}

func (s studySettings) valid() bool {
	if len(s.TimeZone) > 128 || s.TimeZone == "" || strings.EqualFold(s.TimeZone, "Local") {
		return false
	}
	_, err := time.LoadLocation(s.TimeZone)
	return err == nil && (s.NewLimit == nil || validCount(*s.NewLimit)) &&
		(s.ReviewLimit == nil || validCount(*s.ReviewLimit))
}

func validCount(n int64) bool {
	return n >= 0 && n <= maxJSInteger
}

type progressData struct {
	Cards    []json.RawMessage `json:"cards"`
	Reviews  []json.RawMessage `json:"reviews"`
	Settings studySettings     `json:"settings"`
}

type storedCard struct {
	QuizID          string    `json:"quizId"`
	ItemID          string    `json:"itemId"`
	AnswerSignature string    `json:"answerSignature"`
	Card            cardState `json:"card"`
}

type cardState struct {
	Due           string   `json:"due"`
	Stability     *float64 `json:"stability"`
	Difficulty    *float64 `json:"difficulty"`
	ElapsedDays   *float64 `json:"elapsed_days"`
	ScheduledDays *float64 `json:"scheduled_days"`
	Reps          *int64   `json:"reps"`
	Lapses        *int64   `json:"lapses"`
	LearningSteps *int64   `json:"learning_steps,omitempty"`
	State         string   `json:"state"`
	LastReview    string   `json:"last_review,omitempty"`
}

type reviewEntry struct {
	ID            *int64   `json:"id,omitempty"`
	OperationID   string   `json:"operationId"`
	QuizID        string   `json:"quizId"`
	ItemID        string   `json:"itemId"`
	Rating        int      `json:"rating"`
	Source        string   `json:"source"`
	ReviewedAt    string   `json:"reviewedAt"`
	ElapsedMs     *int64   `json:"elapsedMs"`
	StateBefore   string   `json:"stateBefore"`
	StateAfter    string   `json:"stateAfter"`
	DueBefore     string   `json:"dueBefore,omitempty"`
	DueAfter      string   `json:"dueAfter,omitempty"`
	ScheduledDays *float64 `json:"scheduledDays,omitempty"`
}

type reviewOperation struct {
	Card     storedCard     `json:"card"`
	Review   reviewEntry    `json:"review"`
	Expected jsontext.Value `json:"expectedLastReviewAt"`
}

func validState(state string) bool {
	return state == "New" || state == "Learning" || state == "Review" || state == "Relearning"
}

func progressInstant(value string) (int64, bool) {
	t, err := parseTime(value)
	return t.UnixMilli(), err == nil && t.Nanosecond()%int(time.Millisecond) == 0
}

func optionalInstant(value string) (*int64, bool) {
	if value == "" {
		return nil, true
	}
	ms, valid := progressInstant(value)
	return &ms, valid
}

func (c storedCard) validate() (*int64, bool) {
	if !uuidV4.MatchString(c.QuizID) || !uuidV4.MatchString(c.ItemID) || !validState(c.Card.State) {
		return nil, false
	}
	for _, value := range []*float64{c.Card.Stability, c.Card.Difficulty, c.Card.ElapsedDays, c.Card.ScheduledDays} {
		if value == nil || *value < 0 {
			return nil, false
		}
	}
	if c.Card.Reps == nil || c.Card.Lapses == nil || !validCount(*c.Card.Reps) || !validCount(*c.Card.Lapses) ||
		(c.Card.LearningSteps != nil && !validCount(*c.Card.LearningSteps)) {
		return nil, false
	}
	if _, valid := progressInstant(c.Card.Due); !valid {
		return nil, false
	}
	return optionalInstant(c.Card.LastReview)
}

func (r reviewEntry) validate() (int64, bool) {
	if !uuidV4.MatchString(r.QuizID) || !uuidV4.MatchString(r.ItemID) || !uuidV4.MatchString(r.OperationID) ||
		r.Rating < 1 || r.Rating > 4 || (r.Source != "study" && r.Source != "test" && r.Source != "studyAhead") ||
		!validState(r.StateBefore) || !validState(r.StateAfter) ||
		r.ElapsedMs == nil || !validCount(*r.ElapsedMs) || (r.ID != nil && !validCount(*r.ID)) ||
		(r.ScheduledDays != nil && *r.ScheduledDays < 0) {
		return 0, false
	}
	_, beforeValid := optionalInstant(r.DueBefore)
	_, afterValid := optionalInstant(r.DueAfter)
	if !beforeValid || !afterValid {
		return 0, false
	}
	return progressInstant(r.ReviewedAt)
}

type preparedReview struct {
	reviewOperation
	lastReview *int64
	reviewedAt int64
	digest     string
}

func (op reviewOperation) prepare(quizID, itemID string) (preparedReview, bool) {
	last, cardOK := op.Card.validate()
	reviewedAt, reviewOK := op.Review.validate()
	if !cardOK || !reviewOK || last == nil || *last != reviewedAt ||
		!strings.EqualFold(op.Card.QuizID, quizID) || !strings.EqualFold(op.Review.QuizID, quizID) ||
		!strings.EqualFold(op.Card.ItemID, op.Review.ItemID) || (itemID != "" && !strings.EqualFold(itemID, op.Card.ItemID)) ||
		op.Card.Card.State != op.Review.StateAfter {
		return preparedReview{}, false
	}
	var expected *int64
	switch op.Expected.Kind() {
	case 'n':
	case '"':
		var date string
		if err := json.Unmarshal(op.Expected, &date); err != nil {
			return preparedReview{}, false
		}
		instant, valid := progressInstant(date)
		if !valid || instant >= reviewedAt {
			return preparedReview{}, false
		}
		expected = &instant
	default:
		return preparedReview{}, false
	}
	op.Review.ID = nil
	data, err := jsonv2.Marshal(op)
	if err != nil {
		return preparedReview{}, false
	}
	return preparedReview{reviewOperation: op, lastReview: expected, reviewedAt: reviewedAt, digest: tokenHash(string(data))}, true
}

func readProgress(ctx context.Context, tx *sql.Tx, owner, quizID string) (progressData, error) {
	var data progressData
	if quizID != "" {
		var found int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM quizzes WHERE owner_id = ? AND id = ?`, owner, quizID).Scan(&found); err != nil {
			return data, err
		}
	}
	cards, err := readProgressRows(ctx, tx, `SELECT fsrs_json FROM progress WHERE user_id = ? AND (? = '' OR quiz_id = ?) ORDER BY quiz_id, item_id`, owner, quizID)
	if err != nil {
		return data, err
	}
	reviews, err := readProgressRows(ctx, tx, `SELECT review_json FROM review_log WHERE user_id = ? AND (? = '' OR quiz_id = ?) ORDER BY id`, owner, quizID)
	if err != nil {
		return data, err
	}
	newLimit, reviewLimit := int64(20), int64(200)
	data.Settings = studySettings{"UTC", &newLimit, &reviewLimit}
	err = tx.QueryRowContext(ctx, `SELECT time_zone, new_limit, review_limit FROM study_settings WHERE user_id = ?`, owner).
		Scan(&data.Settings.TimeZone, &data.Settings.NewLimit, &data.Settings.ReviewLimit)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return data, err
	}
	data.Cards, data.Reviews = cards, reviews
	return data, nil
}

func readProgressRows(ctx context.Context, tx *sql.Tx, query, owner, quizID string) ([]json.RawMessage, error) {
	rows, err := tx.QueryContext(ctx, query, owner, quizID, quizID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	data := []json.RawMessage{}
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		data = append(data, json.RawMessage(raw))
	}
	return data, rows.Err()
}

func saveStudySettings(ctx context.Context, db quizWriter, owner string, settings studySettings) error {
	_, err := db.ExecContext(ctx, `INSERT INTO study_settings (user_id, time_zone, new_limit, review_limit) VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET time_zone = excluded.time_zone, new_limit = excluded.new_limit,
		review_limit = excluded.review_limit`, owner, settings.TimeZone, settings.NewLimit, settings.ReviewLimit)
	return err
}

func (s *Server) progress(w http.ResponseWriter, r *http.Request) {
	quizID := r.URL.Query().Get("quizId")
	if quizID != "" && !uuidV4.MatchString(quizID) {
		storageError(w, sql.ErrNoRows)
		return
	}
	tx, err := s.db.BeginTx(r.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		storageError(w, err)
		return
	}
	defer tx.Rollback()
	data, err := readProgress(r.Context(), tx, currentOwner(r), quizID)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		storageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, data)
}

func (s *Server) progressSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		methodError(w, "PUT")
		return
	}
	var settings studySettings
	if !readJSON(w, r, &settings, 8192) {
		return
	}
	if !settings.valid() {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Enter a valid IANA time zone and nonnegative daily limits or null")
		return
	}
	if err := saveStudySettings(r.Context(), s.db, currentOwner(r), settings); err != nil {
		storageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (s *Server) reviewBatch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	var input struct {
		QuizID     string            `json:"quizId"`
		Version    string            `json:"version"`
		Operations []reviewOperation `json:"operations"`
	}
	if readJSON(w, r, &input, maxProgressBytes) {
		s.reviewOperations(w, r, input.QuizID, "", input.Version, input.Operations)
	}
}

func (s *Server) reviewOne(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		methodError(w, "PUT")
		return
	}
	var input struct {
		Version   string          `json:"version"`
		Operation reviewOperation `json:"operation"`
	}
	if readJSON(w, r, &input, maxProgressBytes) {
		s.reviewOperations(w, r, r.PathValue("quizId"), r.PathValue("itemId"), input.Version, []reviewOperation{input.Operation})
	}
}

func (s *Server) reviewOperations(w http.ResponseWriter, r *http.Request, quizID, itemID, version string, raw []reviewOperation) {
	if !uuidV4.MatchString(quizID) || (itemID != "" && !uuidV4.MatchString(itemID)) {
		storageError(w, sql.ErrNoRows)
		return
	}
	if len(raw) == 0 || len(raw) > 5000 || version == "" {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "A quiz revision and 1–5000 operations are required")
		return
	}
	operations := make([]preparedReview, 0, len(raw))
	for i, op := range raw {
		prepared, ok := op.prepare(quizID, itemID)
		if !ok {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", fmt.Sprintf("Invalid review operation %d", i+1))
			return
		}
		operations = append(operations, prepared)
	}
	err := s.applyReviews(r.Context(), currentOwner(r), quizID, version, operations)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, errProgressConflict):
		apiError(w, http.StatusConflict, "operation_conflict", "A review operation ID was already used")
	case errors.Is(err, errProgressInput):
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
	default:
		storageError(w, err)
	}
}

func (s *Server) applyReviews(ctx context.Context, owner, quizID, version string, batch []preparedReview) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	data, err := readQuiz(ctx, tx, owner, quizID)
	if err != nil {
		return err
	}
	var q quiz
	if err := jsonv2.Unmarshal(data, &q); err != nil {
		return err
	}
	var items map[string]itemAnswer
	currentVersion := quizETag(data)
	for _, op := range batch {
		var priorDigest, priorReview string
		err := tx.QueryRowContext(ctx, `SELECT operation_digest, review_json FROM review_log WHERE user_id = ? AND operation_id = ?`,
			owner, op.Review.OperationID).Scan(&priorDigest, &priorReview)
		if err == nil {
			if priorDigest == op.digest {
				continue
			}
			if priorDigest == "" {
				// A portable backup contains the review, while the original operation is unavailable.
				var saved reviewEntry
				if err := json.Unmarshal([]byte(priorReview), &saved); err != nil {
					return err
				}
				incoming := op.Review
				incoming.QuizID, incoming.ItemID = saved.QuizID, saved.ItemID
				normalized, err := json.Marshal(incoming)
				if err != nil {
					return err
				}
				if strings.EqualFold(op.Review.QuizID, saved.QuizID) && strings.EqualFold(op.Review.ItemID, saved.ItemID) &&
					string(normalized) == priorReview {
					continue
				}
			}
			return errProgressConflict
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if version != currentVersion {
			return errStale
		}
		if items == nil {
			items, err = answerSignatures(q)
			if err != nil {
				return err
			}
		}
		item, found := items[strings.ToLower(op.Card.ItemID)]
		if !found || op.Card.AnswerSignature != item.signature {
			return fmt.Errorf("%w: the item or answer does not match the quiz", errProgressInput)
		}
		var last sql.NullInt64
		err = tx.QueryRowContext(ctx, `SELECT last_review_at FROM progress WHERE user_id = ? AND quiz_id = ? AND item_id = ?`,
			owner, quizID, item.id).Scan(&last)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if last.Valid != (op.lastReview != nil) || (last.Valid && last.Int64 != *op.lastReview) {
			return errStale
		}
		op.Card.QuizID, op.Card.ItemID = q.ID, item.id
		op.Review.QuizID, op.Review.ItemID = q.ID, item.id
		if err := writeCard(ctx, tx, owner, op.Card, &op.reviewedAt); err != nil {
			return err
		}
		if err := writeReview(ctx, tx, owner, op.Review, op.reviewedAt, op.digest); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func writeCard(ctx context.Context, tx *sql.Tx, owner string, card storedCard, last *int64) error {
	raw, err := json.Marshal(card)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO progress (user_id, quiz_id, item_id, fsrs_json, last_review_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(user_id, quiz_id, item_id) DO UPDATE SET fsrs_json = excluded.fsrs_json, last_review_at = excluded.last_review_at`,
		owner, card.QuizID, card.ItemID, string(raw), last)
	return err
}

func writeReview(ctx context.Context, tx *sql.Tx, owner string, review reviewEntry, reviewedAt int64, digest string) error {
	raw, err := json.Marshal(review)
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO review_log (user_id, quiz_id, item_id, operation_id, reviewed_at, review_json, operation_digest)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, owner, review.QuizID, review.ItemID, review.OperationID, reviewedAt, string(raw), digest)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err == nil && affected == 0 {
		return errProgressConflict
	}
	return err
}
