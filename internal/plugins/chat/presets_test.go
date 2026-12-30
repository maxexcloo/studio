package chat_test

import (
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Administrators keep the presets offered to everyone; others only read them, without uncensored
// ones unless their group allows those.
func TestSharedPresets(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	const path = "/api/plugins/chat/presets"
	names := func(method, path, body string) []string {
		t.Helper()
		out := []string{}
		for _, p := range apitest.ReadJSON[[]settings.ChatPreset](t, apitest.Request(t, f, method, path, body, nil, 200)) {
			out = append(out, p.Name)
		}
		return out
	}
	refused := func(method, path, body string, status int) {
		t.Helper()
		apitest.Request(t, f, method, path, body, nil, status).Body.Close()
	}
	want := func(got []string, want ...string) {
		t.Helper()
		if !slices.Equal(got, want) {
			t.Fatalf("presets are %q, want %q", got, want)
		}
	}
	want(names("GET", path, ""))
	ev := apitest.Stream(t, f, "")
	want(names("PUT", path, `{"name":"Brief / Helper","model":"fixture-chat","instructions":"Answer in one line."}`), "Brief / Helper")
	apitest.EventOf(t, ev, "chat.presets.changed")
	want(names("PUT", path, `{"name":"Open Helper","model":"fixture-chat","uncensored":true}`), "Brief / Helper", "Open Helper")
	want(names("PUT", path+"?name=Brief+%2F+Helper", `{"name":"Helper","model":"fixture-chat"}`), "Helper", "Open Helper")
	refused("PUT", path+"?name=Helper", `{"name":"open helper","model":"fixture-chat"}`, 400)
	refused("PUT", path, `{"name":"Other","model":"fixture-chat","thinking":"most"}`, 400)
	refused("DELETE", path+"?name=Gone", "", 404)

	// An administrator who turned uncensored models off neither sees nor replaces an uncensored preset.
	refused("PUT", "/api/me/features", `{"uncensoredModels":false}`, 200)
	want(names("GET", path, ""), "Helper")
	refused("PUT", path, `{"name":"Another","model":"fixture-chat","uncensored":true}`, 403)
	refused("PUT", path, `{"name":"open helper","model":"fixture-chat"}`, 409)
	refused("DELETE", path+"?name=Open+Helper", "", 409)
	refused("PUT", "/api/me/features", `{"uncensoredModels":true}`, 200)
	want(names("GET", path, ""), "Helper", "Open Helper")

	refused("PUT", "/api/admin/groups/readers", `{"name":"Readers","allModels":true,"features":{}}`, 200)
	apitest.Exec(t, f, "UPDATE accounts SET role='user',group_id='readers' WHERE id=1")
	want(names("GET", path, ""), "Helper")
	refused("PUT", path, `{"name":"Mine","model":"fixture-chat"}`, 403)
	refused("DELETE", path+"?name=Helper", "", 403)
	apitest.Exec(t, f, `UPDATE account_groups SET features='{"uncensoredModels":true}' WHERE id='readers'`)
	want(names("GET", path, ""), "Helper", "Open Helper")
}
