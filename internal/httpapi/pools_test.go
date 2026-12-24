package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestPoolsListOnceWithTheirMetadata(t *testing.T) {
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"object":"list","data":[
				{"id":"pool-x","state":"cold","virtual":true,"pool":["pool-x-fast","pool-x-1card"],"routes_to":"pool-x-fast",
					"metadata":{"display_name":"Pool X","family_name":"krea2"},"capabilities":{"image_generation":true}},
				{"id":"pool-x-fast","state":"cold","capabilities":{"image_generation":true}},
				{"id":"pool-x-1card","state":"cold","capabilities":{"image_generation":true}}]}`)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	models := apitest.ReadJSON[struct {
		Data []struct{ ID, Name, Family string }
	}](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].ID != "pool-x" || models.Data[0].Name != "Pool X" || models.Data[0].Family != "krea2" {
		t.Fatalf("a pool lists once, by its metadata, without its members: %+v", models.Data)
	}
	library := apitest.ReadJSON[struct {
		Data []struct {
			Model struct{ ID string }
			Name  string
		}
	}](t, apitest.Request(t, f, "GET", "/api/library/models", "", nil, 200))
	if len(library.Data) != 1 || library.Data[0].Model.ID != "pool-x" || library.Data[0].Name != "Pool X" {
		t.Fatalf("Library's Models lists a pool once, as /api/models does: %+v", library.Data)
	}
	// Naming a member still forces it.
	member := `{"kind":"image","model":"pool-x-fast","request":{"prompt":"a gum tree","size":"512x512"}}`
	if job := apitest.ReadJSON[struct{ Model string }](t, apitest.Request(t, f, "POST", "/api/jobs", member, nil, 202)); job.Model != "pool-x-fast" {
		t.Fatalf("a member's job keeps the member: %+v", job)
	}
}
