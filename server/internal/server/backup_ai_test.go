package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestAccountBackupRestoresAIPreferencesWithoutCredentials(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: aiAdminPassword})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	key := testAIKey
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://api.openai.com/v1", "backup-model", false, &key), admin, http.StatusOK)
	exported := request(t, h, http.MethodGet, "/api/backup", "", admin, http.StatusOK)
	var backup map[string]json.RawMessage
	if err := json.Unmarshal(exported.Body.Bytes(), &backup); err != nil {
		t.Fatal(err)
	}
	if string(backup["aiPreferences"]) != `{"baseUrl":"https://api.openai.com/v1","model":"backup-model","sendImages":false}` {
		t.Fatalf("backup omitted AI preferences: %s", exported.Body.String())
	}
	if strings.Contains(exported.Body.String(), key) || strings.Contains(exported.Body.String(), "hasKey") {
		t.Fatal("backup disclosed credential data")
	}
	request(t, h, http.MethodPut, aiSettingsPath, aiSettingsBody("https://api.openai.com/v1", "changed-model", true, nil), admin, http.StatusOK)
	request(t, h, http.MethodPut, "/api/backup", exported.Body.String(), admin, http.StatusOK)
	restored := request(t, h, http.MethodGet, aiSettingsPath, "", admin, http.StatusOK)
	if !strings.Contains(restored.Body.String(), `"model":"backup-model"`) || !strings.Contains(restored.Body.String(), `"sendImages":false`) || !strings.Contains(restored.Body.String(), `"hasKey":true`) {
		t.Fatalf("restore changed credentials or omitted preferences: %s", restored.Body.String())
	}
	delete(backup, "aiPreferences")
	legacy, _ := json.Marshal(backup)
	request(t, h, http.MethodPut, "/api/backup", string(legacy), admin, http.StatusOK)
	afterLegacy := request(t, h, http.MethodGet, aiSettingsPath, "", admin, http.StatusOK)
	if afterLegacy.Body.String() != restored.Body.String() {
		t.Fatal("old backups must preserve existing AI settings and credentials")
	}
	backup["aiPreferences"] = json.RawMessage(`{"baseUrl":"https://openrouter.ai/api/v1","model":"portable-model","sendImages":false}`)
	otherProvider, _ := json.Marshal(backup)
	request(t, h, http.MethodPut, "/api/backup", string(otherProvider), admin, http.StatusOK)
	other := request(t, h, http.MethodGet, aiSettingsPath, "", admin, http.StatusOK)
	if !strings.Contains(other.Body.String(), `"hasKey":false`) || !strings.Contains(other.Body.String(), `"model":"portable-model"`) {
		t.Fatalf("another provider must not reuse the existing credential: %s", other.Body.String())
	}
	request(t, h, http.MethodPut, "/api/backup", exported.Body.String(), admin, http.StatusOK)
	returned := request(t, h, http.MethodGet, aiSettingsPath, "", admin, http.StatusOK)
	if returned.Body.String() != restored.Body.String() {
		t.Fatal("restoring another provider discarded the original credential")
	}
	created := createAccount(t, h, admin, "BackupLearner")
	learner := aiLogin(t, h, "BackupLearner", created.PendingPassword)
	request(t, h, http.MethodPut, "/api/backup", exported.Body.String(), learner, http.StatusOK)
	fresh := request(t, h, http.MethodGet, aiSettingsPath, "", learner, http.StatusOK)
	if !strings.Contains(fresh.Body.String(), `"hasKey":false`) || !strings.Contains(fresh.Body.String(), `"sendImages":false`) || !strings.Contains(fresh.Body.String(), `"model":"backup-model"`) {
		t.Fatalf("fresh account did not restore portable preferences: %s", fresh.Body.String())
	}
}

func TestInvalidBackupAIPreferencesLeaveAccountUnchanged(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: aiAdminPassword})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	admin := aiLogin(t, h, "Admin", aiAdminPassword)
	request(t, h, http.MethodPost, "/api/quizzes", sampleQuiz, admin, http.StatusCreated)
	before := request(t, h, http.MethodGet, "/api/backup", "", admin, http.StatusOK)
	for _, preferences := range []string{
		`{"baseUrl":"http://remote.example/v1","model":"model","sendImages":false}`,
		`{"baseUrl":"https://api.openai.com/v1","model":"model"}`,
		`{"baseUrl":"https://api.openai.com/v1","model":"model","sendImages":false,"key":"do-not-import"}`,
	} {
		input := `{"schemaVersion":1,"quizzes":[],"cards":[],"reviews":[],"settings":{"timeZone":"UTC","newLimit":20,"reviewLimit":200},"aiPreferences":` + preferences + `}`
		request(t, h, http.MethodPut, "/api/backup", input, admin, http.StatusUnprocessableEntity)
		after := request(t, h, http.MethodGet, "/api/backup", "", admin, http.StatusOK)
		if before.Body.String() != after.Body.String() {
			t.Fatal("invalid AI preferences changed the existing account")
		}
	}
}
