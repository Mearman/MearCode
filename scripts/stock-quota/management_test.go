// The Go test overlay compiles this in the unmodified gateway's internal/api package.
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

func TestStockManagementWithApplication(t *testing.T) {
	t.Setenv("MANAGEMENT_PASSWORD", "")
	gateway := newTestServerWithOptions(t, WithLocalManagementPassword("local-test"))
	cfg := gateway.cfg.CloneForRuntime()
	cfg.RemoteManagement.SecretKey = "configured-secret"
	gateway.mgmt.SetConfig(cfg)
	_, err := gateway.handlers.AuthManager.Register(context.Background(), &auth.Auth{
		ID: "fixture.json", Provider: "codex", FileName: "fixture.json",
		Attributes: map[string]string{"runtime_only": "true", "api_key": "fixture-token"},
	})
	if err != nil {
		t.Fatal(err)
	}

	vendor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Error("missing token substitution or wrong method")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/usage":
			io.WriteString(w, `{"plan_type":"pro","rate_limit":{"primary_window":{"used_percent":33,"limit_window_seconds":18000,"reset_after_seconds":3600}}}`)
		case "/rate-limit-reset-credits":
			io.WriteString(w, `{"credits":[]}`)
		default:
			t.Errorf("unexpected vendor path %q", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer vendor.Close()

	// Route only the two expected vendor URLs to the fixture. The stock handler still resolves the auth index, replaces the token and makes the actual request.
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v0/management/api-call" {
			var payload map[string]json.RawMessage
			var target string
			if json.NewDecoder(r.Body).Decode(&payload) != nil || json.Unmarshal(payload["url"], &target) != nil {
				t.Error("invalid management call")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			const base = "https://chatgpt.com/backend-api/wham"
			if target != base+"/usage" && target != base+"/rate-limit-reset-credits" {
				t.Errorf("unrecognised vendor URL %q", target)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			payload["url"], _ = json.Marshal(vendor.URL + strings.TrimPrefix(target, base))
			data, err := json.Marshal(payload)
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(data))
			r.ContentLength = int64(len(data))
		}
		gateway.engine.ServeHTTP(w, r)
	}))
	defer hub.Close()
	cmd := exec.CommandContext(t.Context(), "vp", "test", "run", os.Getenv("STOCK_QUOTA_TEST"))
	cmd.Dir = os.Getenv("STOCK_QUOTA_APP")
	cmd.Env = append(os.Environ(), "STOCK_QUOTA_URL="+hub.URL)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}
