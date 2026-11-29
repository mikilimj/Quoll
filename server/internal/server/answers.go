package server

import (
	"context"
	"database/sql"
	json "encoding/json/v2"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
)

type itemAnswer struct {
	id, signature string
}

func answerSignatures(q quiz) (map[string]itemAnswer, error) {
	answers := make(map[string]itemAnswer, len(q.Items))
	lower := cases.Lower(language.Und)
	for _, raw := range q.Items {
		var item struct {
			ID, Type, Match, Back string
			Answer                bool
			Correct, Accepted     []string
			Options               []struct{ ID, Text string }
		}
		if err := json.Unmarshal(raw, &item, json.MatchCaseInsensitiveNames(true)); err != nil {
			return nil, err
		}
		signature := []any{item.Type}
		switch item.Type {
		case "single", "multi":
			var texts []string
			for _, option := range item.Options {
				if slices.Contains(item.Correct, option.ID) {
					texts = append(texts, norm.NFC.String(option.Text))
				}
			}
			signature = appendSortedAnswers(signature, texts)
		case "truefalse":
			signature = append(signature, item.Answer)
		case "fill":
			samples := make([]string, 0, len(item.Accepted))
			seen := make(map[string]bool, len(item.Accepted))
			for _, answer := range item.Accepted {
				normalized := norm.NFC.String(lower.String(strings.Join(strings.FieldsFunc(answer, isWhitespace), " ")))
				if item.Match == "loose" {
					normalized = strings.Map(func(r rune) rune {
						if unicode.IsMark(r) {
							return -1
						}
						if r == 'ł' {
							return 'l'
						}
						return r
					}, norm.NFD.String(normalized))
					normalized = norm.NFC.String(normalized)
				}
				if !seen[normalized] {
					samples = append(samples, normalized)
					seen[normalized] = true
				}
			}
			signature = appendSortedAnswers(append(signature, item.Match), samples)
		case "flashcard":
			signature = append(signature, norm.NFC.String(item.Back))
		}
		encoded, err := json.Marshal(signature)
		if err != nil {
			return nil, err
		}
		answers[strings.ToLower(item.ID)] = itemAnswer{item.ID, string(encoded)}
	}
	return answers, nil
}

func appendSortedAnswers(signature []any, texts []string) []any {
	// JavaScript sorts strings by UTF-16 code units.
	slices.SortFunc(texts, func(a, b string) int {
		return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
	})
	for _, text := range texts {
		signature = append(signature, text)
	}
	return signature
}

func reconcileAnswers(ctx context.Context, tx *sql.Tx, owner string, previous, replacement quiz) error {
	oldItems, err := answerSignatures(previous)
	if err != nil {
		return err
	}
	newItems, err := answerSignatures(replacement)
	if err != nil {
		return err
	}
	for key, old := range oldItems {
		next, survives := newItems[key]
		if !survives || old.signature != next.signature {
			if _, err := tx.ExecContext(ctx, `DELETE FROM progress WHERE user_id = ? AND quiz_id = ? AND item_id = ?`,
				owner, previous.ID, old.id); err != nil {
				return err
			}
		}
		if !survives {
			if _, err := tx.ExecContext(ctx, `DELETE FROM review_log WHERE user_id = ? AND quiz_id = ? AND item_id = ?`,
				owner, previous.ID, old.id); err != nil {
				return err
			}
		} else if previous.ID != replacement.ID || old.id != next.id {
			if _, err := tx.ExecContext(ctx, `UPDATE progress SET fsrs_json = json_set(fsrs_json, '$.quizId', ?, '$.itemId', ?)
				WHERE user_id = ? AND quiz_id = ? AND item_id = ?`, replacement.ID, next.id, owner, previous.ID, old.id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE review_log SET review_json = json_set(review_json, '$.quizId', ?, '$.itemId', ?)
				WHERE user_id = ? AND quiz_id = ? AND item_id = ?`, replacement.ID, next.id, owner, previous.ID, old.id); err != nil {
				return err
			}
		}
	}
	return nil
}
