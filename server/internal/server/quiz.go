package server

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type quiz struct {
	SchemaVersion int              `json:"schemaVersion"`
	ID            string           `json:"id"`
	Title         string           `json:"title"`
	Description   jsontext.Value   `json:"description"`
	Tags          []string         `json:"tags"`
	Items         []jsontext.Value `json:"items"`
	CreatedAt     string           `json:"createdAt"`
	UpdatedAt     string           `json:"updatedAt"`

	description string
	createdAt   time.Time
	updatedAt   time.Time
	data        jsontext.Value
}

type itemFields struct {
	ID          string         `json:"id"`
	Type        string         `json:"type"`
	Question    string         `json:"question"`
	Explanation jsontext.Value `json:"explanation"`
	ImageURL    jsontext.Value `json:"imageUrl"`
}

var uuidV4 = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var utcTimestamp = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$`)

func parseTime(value string) (time.Time, error) {
	if !utcTimestamp.MatchString(value) {
		return time.Time{}, fmt.Errorf("expected an ISO 8601 UTC timestamp")
	}
	return time.Parse(time.RFC3339Nano, value)
}

func validateQuiz(data jsontext.Value) (quiz, error) {
	var q quiz
	if err := json.Unmarshal(data, &q, json.RejectUnknownMembers(true)); err != nil {
		return quiz{}, err
	}
	if q.SchemaVersion != 1 || !uuidV4.MatchString(q.ID) || !validText(q.Title, 200) {
		return quiz{}, fmt.Errorf("quiz requires schema version 1, a UUID v4 and a title of 1–200 characters")
	}
	var err error
	if q.description, err = optionalText(q.Description, 2000); err != nil {
		return quiz{}, fmt.Errorf("description: %w", err)
	}
	if q.createdAt, err = parseTime(q.CreatedAt); err != nil {
		return quiz{}, fmt.Errorf("createdAt: %w", err)
	}
	if q.updatedAt, err = parseTime(q.UpdatedAt); err != nil {
		return quiz{}, fmt.Errorf("updatedAt: %w", err)
	}
	if q.Tags == nil || len(q.Tags) > 20 {
		return quiz{}, fmt.Errorf("tags must be an array of at most 20 labels")
	}
	tags := make(map[string]bool, len(q.Tags))
	for _, tag := range q.Tags {
		if !validText(tag, 50) || tags[tag] {
			return quiz{}, fmt.Errorf("tags must be unique nonblank labels of up to 50 characters")
		}
		tags[tag] = true
	}
	if len(q.Items) < 1 || len(q.Items) > 5000 {
		return quiz{}, fmt.Errorf("expected 1–5000 items")
	}
	items := make(map[string]bool, len(q.Items))
	for i, item := range q.Items {
		id, err := validateItem(item)
		if err != nil {
			return quiz{}, fmt.Errorf("item %d: %w", i+1, err)
		}
		key := strings.ToLower(id)
		if items[key] {
			return quiz{}, fmt.Errorf("item %d has a duplicate ID", i+1)
		}
		items[key] = true
	}
	if err := data.Canonicalize(); err != nil {
		return quiz{}, err
	}
	q.data = data
	return q, nil
}

func validText(text string, max int) bool {
	return strings.TrimFunc(text, isWhitespace) != "" && utf8.RuneCountInString(text) <= max
}

func isWhitespace(r rune) bool {
	return r == '\uFEFF' || (r != '\u0085' && unicode.IsSpace(r))
}

func optionalText(raw jsontext.Value, max int) (string, error) {
	if raw == nil {
		return "", nil
	}
	var text string
	if raw.Kind() != '"' || json.Unmarshal(raw, &text) != nil || utf8.RuneCountInString(text) > max {
		return "", fmt.Errorf("expected a string of up to %d characters", max)
	}
	return text, nil
}

func validateItem(raw jsontext.Value) (string, error) {
	var base itemFields
	if err := json.Unmarshal(raw, &base); err != nil {
		return "", err
	}
	if !uuidV4.MatchString(base.ID) || !validText(base.Question, 2000) {
		return "", fmt.Errorf("expected a UUID v4 and a question of 1–2000 characters")
	}
	if _, err := optionalText(base.Explanation, 2000); err != nil {
		return "", fmt.Errorf("explanation: %w", err)
	}
	if base.ImageURL != nil {
		image, err := optionalText(base.ImageURL, 2048)
		if err != nil || !validImageURL(image) {
			return "", fmt.Errorf("imageUrl must be an HTTPS URL of up to 2048 characters")
		}
	}

	strict := json.RejectUnknownMembers(true)
	switch base.Type {
	case "single", "multi":
		var choice struct {
			itemFields
			Options []struct {
				ID   string `json:"id"`
				Text string `json:"text"`
			} `json:"options"`
			Correct []string `json:"correct"`
		}
		if err := json.Unmarshal(raw, &choice, strict); err != nil {
			return "", err
		}
		if len(choice.Options) < 2 || len(choice.Options) > 6 {
			return "", fmt.Errorf("expected 2–6 options")
		}
		for i, option := range choice.Options {
			if option.ID != string(rune('A'+i)) || !validText(option.Text, 500) {
				return "", fmt.Errorf("options require sequential IDs starting at A and 1–500 characters of text")
			}
		}
		if (base.Type == "single" && len(choice.Correct) != 1) || (base.Type == "multi" && len(choice.Correct) < 2) {
			return "", fmt.Errorf("incorrect number of correct options for type %s", base.Type)
		}
		seen := make(map[string]bool, len(choice.Correct))
		for _, id := range choice.Correct {
			if len(id) != 1 || id[0] < 'A' || int(id[0]-'A') >= len(choice.Options) || seen[id] {
				return "", fmt.Errorf("correct options must be existing, unique option IDs")
			}
			seen[id] = true
		}
	case "truefalse":
		var boolean struct {
			itemFields
			Answer *bool `json:"answer"`
		}
		if err := json.Unmarshal(raw, &boolean, strict); err != nil {
			return "", err
		}
		if boolean.Answer == nil {
			return "", fmt.Errorf("answer must be true or false")
		}
	case "fill":
		var fill struct {
			itemFields
			Accepted []string `json:"accepted"`
			Match    string   `json:"match"`
		}
		if err := json.Unmarshal(raw, &fill, strict); err != nil {
			return "", err
		}
		if len(fill.Accepted) == 0 || (fill.Match != "exact" && fill.Match != "loose") {
			return "", fmt.Errorf("fill requires accepted answers and an exact or loose match")
		}
		for _, answer := range fill.Accepted {
			if strings.TrimFunc(answer, isWhitespace) == "" {
				return "", fmt.Errorf("accepted answers must be nonblank")
			}
		}
	case "flashcard":
		var flashcard struct {
			itemFields
			Back string `json:"back"`
		}
		if err := json.Unmarshal(raw, &flashcard, strict); err != nil {
			return "", err
		}
		if !validText(flashcard.Back, 2000) {
			return "", fmt.Errorf("flashcard back must contain 1–2000 characters")
		}
	default:
		return "", fmt.Errorf("unknown item type")
	}
	return base.ID, nil
}

func validImageURL(image string) bool {
	scheme, rest, ok := strings.Cut(image, "://")
	if !ok || !strings.EqualFold(scheme, "https") || strings.ContainsRune(rest, '\\') || strings.ContainsFunc(rest, isWhitespace) {
		return false
	}
	authority := rest
	if stop := strings.IndexAny(rest, "/?#"); stop >= 0 {
		authority = rest[:stop]
	}
	u, err := url.Parse("https://" + authority)
	if err != nil || u.Hostname() == "" {
		return false
	}
	if port := u.Port(); port != "" {
		_, err = strconv.ParseUint(port, 10, 16)
	}
	return err == nil
}
