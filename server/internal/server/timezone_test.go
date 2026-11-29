package server

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestLoginInitializesLocalTimeZoneAndPreservesSettings(t *testing.T) {
	s := start(t, Config{DataDir: t.TempDir(), AuthEnabled: true, AdminPassword: "SecretAdminPass1"})
	t.Cleanup(func() { _ = s.Close() })
	h := s.Handler(nil)
	login := func(zone string) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{
			"username": "Admin", "password": "SecretAdminPass1", "timeZone": zone,
		})
		request(t, h, "POST", "/api/auth/login", string(body), nil, http.StatusOK)
	}
	login("Europe/Warsaw")
	admin := signIn(t, h, "Admin", "SecretAdminPass1")
	progress := request(t, h, "GET", "/api/progress", "", admin, http.StatusOK)
	var data progressData
	if err := json.Unmarshal(progress.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if data.Settings.TimeZone != "Europe/Warsaw" || *data.Settings.NewLimit != 20 || *data.Settings.ReviewLimit != 200 {
		t.Fatalf("first login must use local time and default limits: %+v", data.Settings)
	}
	request(t, h, "PUT", "/api/progress/settings", `{"timeZone":"America/New_York","newLimit":7,"reviewLimit":null}`, admin, http.StatusOK)
	login("Asia/Tokyo")
	progress = request(t, h, "GET", "/api/progress", "", admin, http.StatusOK)
	if err := json.Unmarshal(progress.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if data.Settings.TimeZone != "America/New_York" || *data.Settings.NewLimit != 7 || data.Settings.ReviewLimit != nil {
		t.Fatalf("later logins must preserve chosen settings: %+v", data.Settings)
	}
	request(t, h, "POST", "/api/auth/login", `{"username":"Admin","password":"SecretAdminPass1","timeZone":"Not/AZone"}`, nil, http.StatusUnprocessableEntity)
}
