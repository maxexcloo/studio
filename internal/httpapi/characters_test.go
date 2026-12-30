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
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
)

// TestCharactersKeepTheirPictures checks that a character keeps its own images by role, that a
// name is the account's once, that another kind of item can't be a picture, and that a picture
// moved to the trash reads as none.
func TestCharactersKeepTheirPictures(t *testing.T) {
	f := apitest.Studio(t, t.TempDir(), "")
	items := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Width: 512, Height: 512}, {Kind: "image", Width: 512, Height: 768}, {Kind: "video", Width: 512, Height: 512}, {Kind: "image", Width: 512, Height: 768}, {Kind: "image", Width: 1024, Height: 576}})
	body := fmt.Sprintf(`{"name":"Mara","appearance":"a tall woman with short silver hair","face":%d,"body":%d}`, items[0], items[1])
	saved := apitest.ReadJSON[characters.Character](t, apitest.Request(t, f, "POST", "/api/characters", body, nil, 200))
	if saved.ID == 0 || saved.Face != items[0] || saved.Body != items[1] || saved.Scene != 0 {
		t.Fatalf("saved: %+v", saved)
	}
	apitest.Request(t, f, "POST", "/api/characters", `{"name":"mara","appearance":"another"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "PUT", fmt.Sprint("/api/characters/", saved.ID), fmt.Sprintf(`{"name":"Mara","appearance":"x","scene":%d}`, items[2]), nil, 400).Body.Close()
	body = fmt.Sprintf(`{"name":"Mara","appearance":"a tall woman with short silver hair","face":%d,"body":%d,"scene":%d,"turnaround":%d}`, items[0], items[1], items[3], items[4])
	saved = apitest.ReadJSON[characters.Character](t, apitest.Request(t, f, "PUT", fmt.Sprint("/api/characters/", saved.ID), body, nil, 200))
	if got := saved.References(); !slices.Equal(got, []int64{items[0], items[4]}) {
		t.Fatalf("references: %v of %+v", got, saved)
	}
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/media/", items[0]), "", nil, 204).Body.Close()
	listed := apitest.ReadJSON[[]characters.Character](t, apitest.Request(t, f, "GET", "/api/characters", "", nil, 200))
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

// What is made with a character shows them, through what is made from it, until they are deleted.
func TestItemsKeepWhoTheyShow(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	found := apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Width: 512, Height: 512}})
	save := func(body string) int64 {
		return apitest.ReadJSON[characters.Character](t, apitest.Request(t, f, "POST", "/api/characters", body, nil, 200)).ID
	}
	mara, tom := save(fmt.Sprintf(`{"name":"Mara","appearance":"a tall sailor","face":%d}`, found[0])), save(`{"name":"Tom","appearance":"a baker"}`)
	apitest.Exec(t, f, `INSERT INTO accounts(id,subject,name) VALUES (900,'other','Other')`)
	apitest.Exec(t, f, `INSERT INTO characters(id,account_id,name,appearance) VALUES (900,900,'Theirs','a diver')`)
	events := apitest.Stream(t, f, "")
	var last int64
	job := func(rest string) items.Media {
		t.Helper()
		body := `{"kind":"image","model":"` + radiancefake.ImageModel + `","request":{"prompt":"a harbour","count":1` + rest
		last = apitest.ReadJSON[store.Job](t, apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202)).ID
		return apitest.ReadJSONBytes[items.Media](t, apitest.EventOf(t, events, "media.created").Data)
	}
	for _, c := range []struct {
		name string
		got  items.Media
		want []int64
	}{
		{"nobody", job(`}}`), nil},
		{"those chosen", job(fmt.Sprintf(`,"characters":[%d,%d,900,999]}}`, tom, mara)), []int64{mara, tom}},
		{"a picture of theirs", job(fmt.Sprintf(`,"references":[{"id":%d}]}}`, found[0])), []int64{mara}},
	} {
		if !slices.Equal(c.got.Characters, c.want) {
			t.Errorf("%s: shows %v, want %v", c.name, c.got.Characters, c.want)
		}
	}
	first := job(fmt.Sprintf(`,"characters":[%d]}}`, tom))
	again := job(fmt.Sprintf(`},"parentId":%d,"action":"recreate"}`, first.ID))
	left := job(fmt.Sprintf(`,"characters":[]},"parentId":%d,"action":"recreate"}`, first.ID))
	if !slices.Equal(again.Characters, []int64{tom}) || len(left.Characters) != 0 {
		t.Errorf("made again it shows %v, and without them %v", again.Characters, left.Characters)
	}
	settings := apitest.ReadJSON[struct{ Characters []int64 }](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/jobs/%d/settings", last-1), "", nil, 200))
	if !slices.Equal(settings.Characters, []int64{tom}) {
		t.Errorf("its job's settings show %v", settings.Characters)
	}
	listed := func(id int64) []int64 { return apitest.IDs(t, f, fmt.Sprintf("/api/media?character=%d&limit=100", id)) }
	if got := listed(tom); len(got) != 3 || !slices.Contains(got, first.ID) || !slices.Contains(got, again.ID) {
		t.Errorf("Tom's gallery lists %v", got)
	}
	if got := listed(mara); len(got) != 3 || !slices.Contains(got, found[0]) {
		t.Errorf("Mara's gallery lists %v", got)
	}
	facets := func() store.GalleryFacets {
		return apitest.ReadJSON[store.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
	}
	if got := facets().Characters; len(got) != 2 || got[0].Label != "Mara" || got[0].Count != 3 {
		t.Errorf("facets %+v", got)
	}
	apitest.Request(t, f, "GET", "/api/media?character=x", "", nil, 400).Body.Close()
	apitest.Request(t, f, "DELETE", fmt.Sprint("/api/characters/", tom), "", nil, 204).Body.Close()
	if got := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprint("/api/media/", first.ID), "", nil, 200)); len(got.Characters) != 0 {
		t.Errorf("an item still shows the deleted %v", got.Characters)
	}
	if got := facets().Characters; len(got) != 1 {
		t.Errorf("facets after deleting Tom %+v", got)
	}
}
