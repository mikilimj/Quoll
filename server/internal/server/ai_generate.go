package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	jsonv2 "encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	maxAIPromptBytes   = 16 << 10
	maxAISourceBytes   = 256 << 10
	maxAIImages        = 8
	maxAIResponseBytes = 2 << 20
)

const aiCSVInstructions = `Generate a quiz for Quoll. Output only UTF-8 CSV using this header:

id,type,question,option_a,option_b,option_c,option_d,option_e,option_f,correct,back,explanation,image_url,tags,match

Write one row per item and leave id blank. For single or multi use two to six consecutive options starting at option_a.
In correct, use one option letter for single and a quoted list of at least two letters (e.g. "A,C") for multi.
For truefalse use true or false in correct. For fill separate answers with | in correct and set match to exact or loose.
For flashcard put the answer in back and leave correct empty. Leave fields for other item types blank.
Use | between tags and at most 20 distinct tags. Only use a relevant HTTPS image URL from the source.
Quote fields containing a comma, line break, or double quote, doubling any embedded quote.

Example row:
,truefalse,The Pacific Ocean is the largest ocean on Earth.,,,,,,,true,,True by area.,,geography,`

type aiGeneration struct {
	Prompt string   `json:"prompt"`
	Source string   `json:"source"`
	Images []string `json:"images"`
}

type aiMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type aiContent struct {
	Type     string      `json:"type"`
	Text     string      `json:"text,omitempty"`
	ImageURL *aiImageURL `json:"image_url,omitempty"`
}

type aiImageURL struct {
	URL string `json:"url"`
}

type aiResult struct {
	CSV string `json:"csv"`
}

var errAIImagesTooLarge = errors.New("AI image limit exceeded")
var errAIInvalidImage = errors.New("invalid AI image")

func (s *Server) aiGenerate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodError(w, "POST")
		return
	}
	owner := currentOwner(r)
	if !s.limits.allow(w, "ai:"+owner, 5, time.Minute, s.now()) {
		return
	}
	p := s.ai
	requestLimit := int64(base64.StdEncoding.EncodedLen(p.imageBytes) + 6*(maxAIPromptBytes+maxAISourceBytes) + 4096)
	var input aiGeneration
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(p.client.Timeout))
	read := readJSON(w, r, &input, requestLimit)
	_ = controller.SetReadDeadline(time.Time{})
	if !read {
		return
	}
	if len(input.Prompt) > maxAIPromptBytes || len(input.Source) > maxAISourceBytes || len(input.Images) > maxAIImages {
		apiError(w, http.StatusRequestEntityTooLarge, "body_too_large", "The prompt, source, or image count exceeds its limit")
		return
	}
	if strings.TrimSpace(input.Prompt) == "" {
		apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Enter a prompt for the quiz")
		return
	}
	var baseURL, model string
	var sendImages bool
	var ciphertext []byte
	err := s.db.QueryRowContext(r.Context(), `SELECT base_url, model, send_images, key_ciphertext
		FROM ai_settings WHERE owner_id = ?`, owner).Scan(&baseURL, &model, &sendImages, &ciphertext)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		aiStorageError(w)
		return
	}
	if baseURL == "" || model == "" {
		apiError(w, http.StatusUnprocessableEntity, "ai_not_configured", "Set an AI provider base URL and model in Settings")
		return
	}
	u, origin, err := aiProviderURL(baseURL, p.hosts)
	if err != nil {
		aiProviderError(w, err)
		return
	}

	if !sendImages {
		input.Images = nil
	}
	if err := validateAIImages(input.Images, p.imageBytes); err != nil {
		if errors.Is(err, errAIImagesTooLarge) {
			apiError(w, http.StatusRequestEntityTooLarge, "body_too_large", "The combined image size exceeds the configured limit")
		} else {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Use valid JPEG, PNG, WebP, or GIF image attachments")
		}
		return
	}

	text := input.Prompt
	if input.Source != "" {
		text += "\n\nSource material:\n" + input.Source
	}
	var content any = text
	if len(input.Images) != 0 {
		parts := []aiContent{{Type: "text", Text: text}}
		for _, image := range input.Images {
			parts = append(parts, aiContent{Type: "image_url", ImageURL: &aiImageURL{URL: image}})
		}
		content = parts
	}
	body, err := jsonv2.Marshal(struct {
		Model    string      `json:"model"`
		Messages []aiMessage `json:"messages"`
	}{model, []aiMessage{{Role: "system", Content: aiCSVInstructions}, {Role: "user", Content: content}}})
	if err != nil {
		aiProviderError(w, err)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, u.JoinPath("chat", "completions").String(), bytes.NewReader(body))
	if err != nil {
		aiProviderError(w, err)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if len(ciphertext) != 0 {
		key, err := p.aead.Open(nil, nil, ciphertext, aiKeyScope(owner, origin))
		if err != nil {
			apiError(w, http.StatusUnprocessableEntity, "ai_key_unavailable", "Re-enter the AI provider key in Settings")
			return
		}
		req.Header.Set("Authorization", "Bearer "+string(key))
		clear(key)
	}
	res, err := p.client.Do(req)
	if err != nil {
		aiProviderError(w, err)
		return
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusTooManyRequests:
		apiError(w, http.StatusTooManyRequests, "ai_provider_rate_limited", "The AI provider is rate limiting requests")
		return
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		aiProviderError(w, context.DeadlineExceeded)
		return
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		aiProviderError(w, errors.New("AI provider returned an unsuccessful status"))
		return
	}
	if res.ContentLength > maxAIResponseBytes {
		aiResponseTooLarge(w)
		return
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAIResponseBytes+1))
	if err != nil {
		aiProviderError(w, err)
		return
	}
	if len(data) > maxAIResponseBytes {
		aiResponseTooLarge(w)
		return
	}
	var reply struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := jsonv2.Unmarshal(data, &reply); err != nil || len(reply.Choices) == 0 || strings.TrimSpace(reply.Choices[0].Message.Content) == "" {
		apiError(w, http.StatusBadGateway, "ai_invalid_response", "The AI provider did not return CSV content")
		return
	}
	result, err := jsonv2.Marshal(aiResult{CSV: reply.Choices[0].Message.Content})
	if err != nil {
		aiProviderError(w, err)
		return
	}
	if len(result) > maxAIResponseBytes {
		aiResponseTooLarge(w)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(result)
}

func aiResponseTooLarge(w http.ResponseWriter) {
	apiError(w, http.StatusBadGateway, "ai_response_too_large", "The AI provider response exceeded 2 MiB")
}

func aiProviderError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errAIDestination):
		apiError(w, http.StatusUnprocessableEntity, "invalid_provider", "The AI provider destination is not permitted")
	case errors.Is(err, context.DeadlineExceeded):
		apiError(w, http.StatusGatewayTimeout, "ai_timeout", "The AI provider request timed out")
	default:
		apiError(w, http.StatusBadGateway, "ai_provider_failed", "The AI provider request failed")
	}
}

func validateAIImages(images []string, remaining int) error {
	for _, image := range images {
		prefix, encoded, ok := strings.Cut(image, ",")
		if !ok || len(encoded)%4 != 0 || strings.ContainsAny(encoded, "\r\n") {
			return errAIInvalidImage
		}
		unpadded := strings.TrimRight(encoded, "=")
		padding := len(encoded) - len(unpadded)
		if padding > 2 || strings.ContainsRune(unpadded, '=') {
			return errAIInvalidImage
		}
		size := len(encoded)/4*3 - padding
		if size > remaining {
			return errAIImagesTooLarge
		}
		remaining -= size
		decoder := base64.NewDecoder(base64.StdEncoding.Strict(), strings.NewReader(encoded))
		var head [12]byte
		n, err := io.ReadFull(decoder, head[:])
		if (err != nil && err != io.ErrUnexpectedEOF) || !aiImageMatches(prefix, head[:n]) {
			return errAIInvalidImage
		}
		if _, err := io.Copy(io.Discard, decoder); err != nil {
			return errAIInvalidImage
		}
	}
	return nil
}

func aiImageMatches(prefix string, head []byte) bool {
	switch prefix {
	case "data:image/jpeg;base64":
		return bytes.HasPrefix(head, []byte{0xff, 0xd8, 0xff})
	case "data:image/png;base64":
		return bytes.HasPrefix(head, []byte("\x89PNG\r\n\x1a\n"))
	case "data:image/webp;base64":
		return len(head) == 12 && bytes.HasPrefix(head, []byte("RIFF")) && bytes.HasSuffix(head, []byte("WEBP"))
	case "data:image/gif;base64":
		return bytes.HasPrefix(head, []byte("GIF87a")) || bytes.HasPrefix(head, []byte("GIF89a"))
	}
	return false
}
