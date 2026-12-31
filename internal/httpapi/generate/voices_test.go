package generate_test

import (
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/voices"
)

type listedVoices struct {
	Voices   []voices.Voice
	Starters []string
}

// A voice keeps its clip and words under a name that is the account's once, and goes while its clip is in the trash.
func TestVoicesKeepTheirClipAndWords(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	ids := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "audio"}, {Kind: "audio"}, {Kind: "image", Width: 512, Height: 512}})
	apitest.Exec(t, f, "UPDATE media SET prompt='G''day.' WHERE id=?", ids[0])
	apitest.Exec(t, f, "UPDATE media SET prompt='' WHERE id=?", ids[1])
	list := func() listedVoices {
		t.Helper()
		return apitest.ReadJSON[listedVoices](t, apitest.Request(t, f, "GET", "/api/voices", "", nil, 200))
	}
	if got := list(); len(got.Voices) != 0 || len(got.Starters) != 6 {
		t.Fatalf("to begin with: %+v", got)
	}
	save := func(method, path, name string, clip int64, said string, status int) voices.Voice {
		t.Helper()
		res := apitest.Request(t, f, method, path, fmt.Sprintf(`{"name":%q,"media":%d,"transcript":%q}`, name, clip, said), nil, status)
		if status != 200 {
			res.Body.Close()
			return voices.Voice{}
		}
		return apitest.ReadJSON[voices.Voice](t, res)
	}
	mara := save("POST", "/api/voices", "Mara", ids[0], "", 200)
	if mara.Transcript != "G'day." {
		t.Fatalf("speech Studio made has its own words: %+v", mara)
	}
	save("POST", "/api/voices", "Ann", ids[1], "", 400)
	save("POST", "/api/voices", "Ann", ids[2], "Hello.", 400)
	save("POST", "/api/voices", " ", ids[1], "Hello.", 400)
	save("POST", "/api/voices", "mara", ids[1], "Hello.", 409)
	path := fmt.Sprint("/api/voices/", mara.ID)
	if got := save("PUT", path, "Mara Two", ids[1], "Hello.", 200); got.ID != mara.ID || got.Media != ids[1] || got.Transcript != "Hello." {
		t.Fatalf("changed: %+v", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/media/", ids[1]), "", nil, 204).Body.Close()
	if got := list(); len(got.Voices) != 0 {
		t.Fatalf("listed with its clip in the trash: %+v", got)
	}
	again := save("POST", "/api/voices", "Mara Two", ids[0], "", 200)
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/voices/", again.ID), "", nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/voices/", again.ID), "", nil, 404).Body.Close()
}

// A starter joins the gallery and the voices once, and is no longer offered while saved.
func TestAStarterVoiceIsSavedOnce(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	saved := apitest.ReadJSON[voices.Voice](t, apitest.Request(t, f, "POST", "/api/voices/starter", `{"name":"irish man"}`, nil, 200))
	if saved.Name != "Irish Man" || saved.Media == 0 || saved.Transcript == "" {
		t.Fatalf("saved: %+v", saved)
	}
	got := apitest.ReadJSON[listedVoices](t, apitest.Request(t, f, "GET", "/api/voices", "", nil, 200))
	if len(got.Voices) != 1 || len(got.Starters) != 5 || slices.Contains(got.Starters, "Irish Man") {
		t.Fatalf("listed: %+v", got)
	}
	apitest.Request(t, f, "POST", "/api/voices/starter", `{"name":"Irish Man"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "POST", "/api/voices/starter", `{"name":"Nobody"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/voices/", saved.ID), "", nil, 204).Body.Close()
	if again := apitest.ReadJSON[voices.Voice](t, apitest.Request(t, f, "POST", "/api/voices/starter", `{"name":"Irish Man"}`, nil, 200)); again.Media != saved.Media {
		t.Fatalf("its clip was added twice: %+v after %+v", again, saved)
	}
}
