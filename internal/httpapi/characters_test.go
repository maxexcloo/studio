package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// TestCharactersKeepTheirPictures checks that a character keeps its own images by role, that a
// name is the account's once, that another kind of item can't be a picture, and that a picture
// moved to the trash reads as none.
func TestCharactersKeepTheirPictures(t *testing.T) {
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Width: 512, Height: 512}, {Kind: "image", Width: 512, Height: 768}, {Kind: "video", Width: 512, Height: 512}, {Kind: "image", Width: 512, Height: 768}, {Kind: "image", Width: 1024, Height: 576}})
	body := fmt.Sprintf(`{"name":"Mara","appearance":"a tall woman with short silver hair","face":%d,"body":%d}`, items[0], items[1])
	saved := apitest.ReadJSON[store.Character](t, apitest.Request(t, f, "POST", "/api/characters", body, nil, 200))
	if saved.ID == 0 || saved.Face != items[0] || saved.Body != items[1] || saved.Scene != 0 {
		t.Fatalf("saved: %+v", saved)
	}
	apitest.Request(t, f, "POST", "/api/characters", `{"name":"mara","appearance":"another"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "PUT", fmt.Sprint("/api/characters/", saved.ID), fmt.Sprintf(`{"name":"Mara","appearance":"x","scene":%d}`, items[2]), nil, 400).Body.Close()
	body = fmt.Sprintf(`{"name":"Mara","appearance":"a tall woman with short silver hair","face":%d,"body":%d,"scene":%d,"turnaround":%d}`, items[0], items[1], items[3], items[4])
	saved = apitest.ReadJSON[store.Character](t, apitest.Request(t, f, "PUT", fmt.Sprint("/api/characters/", saved.ID), body, nil, 200))
	if got := saved.References(); !slices.Equal(got, []int64{items[0], items[4]}) {
		t.Fatalf("references: %v of %+v", got, saved)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/media/", items[0]), "", nil, 204).Body.Close()
	listed := apitest.ReadJSON[[]store.Character](t, apitest.Request(t, f, "GET", "/api/characters", "", nil, 200))
	if len(listed) != 1 || listed[0].Face != 0 || listed[0].Body != items[1] {
		t.Fatalf("listed after the face was deleted: %+v", listed)
	}
	if got := listed[0].Prompt("walking on a beach"); got != "a tall woman with short silver hair\n\nwalking on a beach" || listed[0].Prompt(got) != got {
		t.Fatalf("prompt: %q", got)
	}
	h3 := "integrated_multimodal_description: [Shot 1] Live-action, she walks.\n\noverall_soundscape: Waves."
	if got := listed[0].Prompt(h3); got != "integrated_multimodal_description: [Shot 1] a tall woman with short silver hair. Live-action, she walks.\n\noverall_soundscape: Waves." || listed[0].Prompt(got) != got {
		t.Fatalf("H3 prompt: %q", got)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/characters/", saved.ID), "", nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/characters/", saved.ID), "", nil, 404).Body.Close()
}

func TestACharactersPictureIsMadeFromTheirCard(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	job := apitest.ReadJSON[store.Job](t, apitest.Request(t, f, "POST", "/api/characters/pictures",
		`{"name":"Mara","appearance":"a tall sailor","role":"face","model":"`+radiancefake.ImageModel+`","provider":"radiance","run":"r"}`, nil, 202))
	if prompt := string(apitest.RequestOf(t, f, job.ID)["prompt"]); !strings.Contains(prompt, "a tall sailor") {
		t.Errorf("the picture should show their appearance: %s", prompt)
	}
	apitest.Request(t, f, "POST", "/api/characters/pictures", `{"role":"hat","model":"`+radiancefake.ImageModel+`"}`, nil, 400).Body.Close()
}
