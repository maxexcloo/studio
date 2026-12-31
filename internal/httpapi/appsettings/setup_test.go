package appsettings_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	radianceapi "github.com/maxexcloo/studio/internal/radiance"
)

func TestSetupOpensForTheFirstAdministratorUntilFinished(t *testing.T) {
	db := apitest.OpenStore(t)
	accounts, err := auth.New(t.Context(), db, config.Auth{Mode: "local"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	registered := map[string]plugin.Plugin{"civitai": civitai.Plugin{}}
	list := config.Settings(plugin.SettingTypes(registered))
	file, _ := config.Read("")
	settings := &appsettings.Settings{File: file, List: list, Running: file.Values(list, nil), Check: func(c config.Config, _ string) error {
		_, err := plugin.Check(registered, c.Plugins, plugin.Services{})
		return err
	}}
	server := httptest.NewServer(httpapi.API{Auth: accounts, DB: db, Events: events.New(), Settings: settings, Radiance: radianceapi.New("http://127.0.0.1:1", "")}.Handler())
	defer server.Close()
	browser := func() apitest.Fixture {
		return apitest.Fixture{URL: server.URL, Client: apitest.NewClient(server), DB: db}
	}
	opens := func(f apitest.Fixture) bool {
		return apitest.ReadJSON[struct{ Setup bool }](t, apitest.Request(t, f, "GET", "/api/me", "", nil, 200)).Setup
	}

	admin := browser()
	apitest.Request(t, admin, "POST", "/api/sign-in/set-up", `{"username":"ada","password":"correct horse"}`, nil, 204).Body.Close()
	if !opens(admin) {
		t.Error("a new Studio's administrator isn't offered the setup steps")
	}
	apitest.Request(t, admin, "POST", "/api/admin/accounts", `{"name":"Bea","subject":"bea","role":"user","groupId":"user","password":"bea's first one"}`, nil, 201).Body.Close()
	bea := browser()
	apitest.Request(t, bea, "POST", "/api/sign-in", `{"username":"bea","password":"bea's first one"}`, nil, 204).Body.Close()
	if opens(bea) {
		t.Error("the setup steps opened for a user")
	}
	apitest.Request(t, bea, "POST", "/api/admin/setup", "", nil, 403).Body.Close()

	// An off plugin says which key it still needs, as far as the file and environment give one.
	missing := func() string {
		for _, s := range apitest.ReadJSON[[]struct{ Key, Missing string }](t, apitest.Request(t, admin, "GET", "/api/admin/settings", "", nil, 200)) {
			if s.Key == "plugins.civitai.enabled" {
				return s.Missing
			}
		}
		return ""
	}
	if got := missing(); got != "the environment variable STUDIO_CIVITAI_API_KEY" {
		t.Errorf("Civitai without a key misses %q", got)
	}

	apitest.Request(t, admin, "POST", "/api/admin/setup", "", nil, 204).Body.Close()
	if opens(admin) {
		t.Error("finished setup steps opened again")
	}
}

func TestRadianceAddressFailuresSayWhy(t *testing.T) {
	status, body := 200, `{"data":[]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
	defer server.Close()
	for _, c := range []struct {
		url, key string
		status   int
		body     string
		want     string
	}{
		{server.URL, "", 200, `{"data":[]}`, ""},
		{server.URL, "", 200, `<html>`, "isn't Radiance"},
		{server.URL, "", 200, `{}`, "isn't Radiance"},
		{server.URL, "", 404, ``, "isn't Radiance"},
		{server.URL, "", 401, ``, "asks for a key"},
		{server.URL, "wrong", 401, ``, "refused Studio's key"},
		{server.URL, "", 503, ``, "HTTP 503"},
		{"http://127.0.0.1:1", "", 200, ``, "Nothing answers"},
		{"localhost:8000", "", 200, ``, "whole address"},
		{strings.Replace(server.URL, "http:", "https:", 1), "", 200, ``, "doesn't use HTTPS"},
	} {
		status, body = c.status, c.body
		err := radianceapi.New(c.url, c.key).Reach(t.Context())
		if (err == nil) != (c.want == "") || (err != nil && !strings.Contains(err.Error(), c.want)) {
			t.Errorf("%s answering %d %q reads %v, want %q", c.url, c.status, c.body, err, c.want)
		}
	}
}
