package httpapi_test

import (
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store"
)

// An account without uncensored models neither sees nor saves its own uncensored presets, which are
// back once it may use them.
func TestUncensoredPresetsHideWithoutAccess(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	const path = "/api/preferences"
	want := func(method, body string, want ...string) {
		t.Helper()
		prefs := apitest.ReadJSON[store.Preferences](t, apitest.Request(t, f, method, path, body, nil, 200))
		var got []string
		for _, p := range *prefs.ChatPresets {
			got = append(got, p.Name)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("presets are %q, want %q", got, want)
		}
	}
	want("PATCH", `{"chatPresets":[{"name":"Helper","model":"m"},{"name":"Open Helper","model":"m","uncensored":true}]}`, "Helper", "Open Helper")
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":true}`, nil, 200).Body.Close()
	want("GET", "", "Helper")
	want("PATCH", `{"chatPresets":[{"name":"Brief Helper","model":"m"}]}`, "Brief Helper")
	apitest.Request(t, f, "PATCH", path, `{"chatPresets":[{"name":"Other","model":"m","uncensored":true}]}`, nil, 403).Body.Close()
	apitest.Request(t, f, "PATCH", path, `{"chatPresets":[{"name":"open helper","model":"m"}]}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	want("GET", "", "Brief Helper", "Open Helper")
}
