package personal_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// An account without uncensored models neither sees nor saves its own uncensored presets, which are
// back once it may use them.
func TestUncensoredPresetsHideWithoutAccess(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	const path = "/api/preferences"
	want := func(method, body string, want ...string) {
		t.Helper()
		prefs := apitest.ReadJSON[settings.Preferences](t, apitest.Request(t, f, method, path, body, nil, 200))
		var got []string
		for _, p := range *prefs.ChatPresets {
			got = append(got, p.Name)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("presets are %q, want %q", got, want)
		}
	}
	want("PATCH", `{"chatPresets":[{"name":"Helper","model":"m"},{"name":"Open Helper","model":"m","uncensored":true}]}`, "Helper", "Open Helper")
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	want("GET", "", "Helper")
	want("PATCH", `{"chatPresets":[{"name":"Brief Helper","model":"m"}]}`, "Brief Helper")
	apitest.Request(t, f, "PATCH", path, `{"chatPresets":[{"name":"Other","model":"m","uncensored":true}]}`, nil, 403).Body.Close()
	apitest.Request(t, f, "PATCH", path, `{"chatPresets":[{"name":"open helper","model":"m"}]}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	want("GET", "", "Brief Helper", "Open Helper")
}

// A change's event carries that change alone, as it now stands; a reset's carries what is left.
func TestPreferencesEventCarriesOnlyTheChange(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	const path = "/api/preferences"
	patch := func(body string) {
		t.Helper()
		apitest.Request(t, f, "PATCH", path, body, nil, 200).Body.Close()
	}
	patch(`{"appearance":{"accent":"teal"},"chatDraft":"` + strings.Repeat("x", 4096) + `","imageCount":3,
		"chatPresets":[{"name":"Open Helper","model":"m","uncensored":true}]}`)
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	stream := apitest.Stream(t, f, "")
	// Pages opened before Chat kept what was read send it here, which changes nothing.
	patch(`{"chatRead":{"c":{"at":1,"message":2}}}`)
	for _, c := range []struct{ body, want string }{
		{`{"seenImages":5}`, `{"seenImages":5}`},
		{`{"appearance":{"preset":"bloom"}}`, `{"appearance":{"accent":"teal","preset":"bloom"}}`},
		{`{"imageModel":"","videoSeconds":0,"promptHistory":false}`, `{"imageModel":"","promptHistory":false,"videoSeconds":0}`},
		// The preset the account can't see is kept, and the event doesn't show it.
		{`{"chatPresets":[{"name":"Helper","model":"m"}]}`, `{"chatPresets":[{"name":"Helper","model":"m"}]}`},
	} {
		patch(c.body)
		ev := apitest.Until(t, stream, func(ev apitest.Event) bool { return strings.HasPrefix(ev.Kind, "preferences.") })
		var got, want any
		if err := json.Unmarshal(ev.Data, &got); err != nil {
			t.Fatal(err)
		}
		_ = json.Unmarshal([]byte(c.want), &want)
		a, _ := json.Marshal(got)
		b, _ := json.Marshal(want)
		if ev.Kind != "preferences.patched" || string(a) != string(b) {
			t.Errorf("%s sent %s %s, want %s", c.body, ev.Kind, ev.Data, c.want)
		}
	}
	if raw := apitest.ReadJSON[map[string]any](t, apitest.Request(t, f, "GET", path, "", nil, 200)); raw["chatRead"] != nil || raw["imageCount"] != 3.0 {
		t.Errorf("the preferences read back as %v", raw)
	}
	apitest.Request(t, f, "DELETE", path, "", nil, 200).Body.Close()
	left := apitest.EventOf(t, stream, "preferences.changed")
	if data := string(left.Data); !strings.Contains(data, `"seenImages":5`) || strings.Contains(data, "appearance") {
		t.Errorf("the reset sent %s", data)
	}
}
