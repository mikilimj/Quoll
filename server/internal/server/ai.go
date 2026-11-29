package server

import (
	"crypto/cipher"
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

const maxAISettingsBytes = 64 << 10

type aiProxy struct {
	aead       cipher.AEAD
	client     *http.Client
	hosts      map[string]bool
	imageBytes int
}

type publicAISettings struct {
	BaseURL    string `json:"baseUrl"`
	Model      string `json:"model"`
	HasKey     bool   `json:"hasKey"`
	SendImages bool   `json:"sendImages"`
}

func (s *Server) aiSettings(w http.ResponseWriter, r *http.Request) {
	ctx, owner := r.Context(), currentOwner(r)
	switch r.Method {
	case http.MethodGet:
		settings := publicAISettings{SendImages: true}
		var keyOrigin string
		err := s.db.QueryRowContext(ctx, `SELECT base_url, model, key_ciphertext IS NOT NULL, send_images, origin
			FROM ai_settings WHERE owner_id = ?`, owner).Scan(&settings.BaseURL, &settings.Model, &settings.HasKey, &settings.SendImages, &keyOrigin)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			aiStorageError(w)
			return
		}
		if settings.HasKey {
			_, origin, err := aiProviderURL(settings.BaseURL, s.ai.hosts)
			settings.HasKey = err == nil && origin == keyOrigin
		}
		writeJSON(w, http.StatusOK, settings)
	case http.MethodPut:
		var input struct {
			BaseURL    *string `json:"baseUrl"`
			Model      *string `json:"model"`
			SendImages *bool   `json:"sendImages"`
			Key        *string `json:"key"`
		}
		if !readJSON(w, r, &input, maxAISettingsBytes) {
			return
		}
		if input.BaseURL == nil || input.Model == nil || input.SendImages == nil {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Base URL, model, and send-images preference are required")
			return
		}
		baseURL, model := strings.TrimSpace(*input.BaseURL), strings.TrimSpace(*input.Model)
		if len(baseURL) > 2048 || len(model) > 256 {
			apiError(w, http.StatusUnprocessableEntity, "validation_failed", "An AI setting exceeds its length limit")
			return
		}
		var origin string
		var ciphertext []byte
		if baseURL != "" {
			u, normalizedOrigin, err := aiProviderURL(baseURL, s.ai.hosts)
			if err != nil {
				apiError(w, http.StatusUnprocessableEntity, "invalid_provider", "Use an allowlisted public HTTPS provider URL without credentials, a query, or a fragment")
				return
			}
			baseURL, origin = u.String(), normalizedOrigin
		}
		if input.Key != nil && *input.Key != "" {
			key := *input.Key
			if baseURL == "" || len(key) > 4096 || strings.IndexFunc(key, func(c rune) bool { return c < '!' || c > '~' }) >= 0 {
				apiError(w, http.StatusUnprocessableEntity, "validation_failed", "Set a provider URL and enter an API key without spaces or special formatting")
				return
			}
			ciphertext = s.ai.aead.Seal(nil, nil, []byte(key), aiKeyScope(owner, origin))
		}
		settings := publicAISettings{BaseURL: baseURL, Model: model, SendImages: *input.SendImages}
		err := s.db.QueryRowContext(ctx, `INSERT INTO ai_settings (owner_id, base_url, origin, model, send_images, key_ciphertext)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET base_url = excluded.base_url,
			origin = excluded.origin, model = excluded.model, send_images = excluded.send_images,
			key_ciphertext = CASE WHEN ? OR ai_settings.origin <> excluded.origin THEN excluded.key_ciphertext ELSE ai_settings.key_ciphertext END
			RETURNING key_ciphertext IS NOT NULL`, owner, baseURL, origin, model, *input.SendImages, ciphertext, input.Key != nil).Scan(&settings.HasKey)
		if err != nil {
			aiStorageError(w)
			return
		}
		writeJSON(w, http.StatusOK, settings)
	default:
		methodError(w, "GET, PUT")
	}
}

func aiKeyScope(owner, origin string) []byte {
	return []byte(owner + "\x00" + origin)
}

func aiStorageError(w http.ResponseWriter) {
	apiError(w, http.StatusInternalServerError, "internal_error", "The server could not access AI settings")
}
