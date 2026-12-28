package httpapi_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// A model whose name says it is uncensored needs Uncensored Models though nobody marked it and
// Library holds no record of it, shows as on in Library, and stays so when saved without the mark.
func TestAModelNamedUncensoredNeedsAccess(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"data":[{"id":"painter","capabilities":{"image_generation":true}},{"id":"painter-abliterated","capabilities":{"image_generation":true}},
			{"id":"talker","state":"resident","capabilities":{"chat":true}},{"id":"talker-heretic","state":"resident","capabilities":{"chat":true}}]}`)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	allow := func(on bool) {
		t.Helper()
		apitest.Request(t, f, "PUT", "/api/me/features", fmt.Sprintf(`{"uncensoredModels":%t}`, on), nil, 200).Body.Close()
	}
	type summary struct {
		Model           struct{ ID string }
		Uncensored      bool
		NamedUncensored bool
	}
	listed := func() (ids, uncensored []string) {
		t.Helper()
		for _, m := range apitest.ReadJSON[struct{ Data []summary }](t, apitest.Request(t, f, "GET", "/api/library/models", "", nil, 200)).Data {
			ids = append(ids, m.Model.ID)
			if m.Uncensored && m.NamedUncensored {
				uncensored = append(uncensored, m.Model.ID)
			}
		}
		slices.Sort(ids)
		slices.Sort(uncensored)
		return ids, uncensored
	}
	refused := func() {
		t.Helper()
		allow(false)
		if ids, _ := listed(); !slices.Equal(ids, []string{"painter", "talker"}) {
			t.Errorf("an account without Uncensored Models is shown %v", ids)
		}
		job := `{"kind":"image","model":%q,"request":{"prompt":"a tree"}}`
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(job, "painter-abliterated"), nil, 403).Body.Close()
		apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(job, "painter"), nil, 202).Body.Close()
		apitest.Request(t, f, "POST", "/api/plugins/chat/conversations", `{"title":"Trees","model":"talker-heretic"}`, nil, 400).Body.Close()
		apitest.Request(t, f, "GET", "/api/library/items/models/painter-abliterated", "", nil, 403).Body.Close()
		if items := apitest.ReadJSON[apitest.Pages[libraryItem]](t, apitest.Request(t, f, "GET", "/api/library/items/models?q=Painter", "", nil, 200)); len(items.Items) != 0 {
			t.Errorf("an account without Uncensored Models is shown the records %+v", items.Items)
		}
		allow(true)
	}
	refused()
	if _, uncensored := listed(); !slices.Equal(uncensored, []string{"painter-abliterated", "talker-heretic"}) {
		t.Errorf("Library shows %v as uncensored by name", uncensored)
	}

	saved := apitest.ReadJSON[struct{ Uncensored, NamedUncensored bool }](t, apitest.Request(t, f, "PUT", "/api/library/items/models/painter-abliterated",
		`{"name":"Painter","uncensored":false,"data":{"kind":"image"}}`, nil, 201))
	if !saved.Uncensored || !saved.NamedUncensored {
		t.Errorf("a record saved without the mark reads %+v", saved)
	}
	refused()
}
