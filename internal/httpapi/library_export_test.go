package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// An export holds every record of its kind, which saved into another Studio, as Import Record… does,
// exports the same there.
func TestLibraryExportsWholeAndSavesElsewhere(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	from, to := libraryStudio(t, upstream.URL), libraryStudio(t, upstream.URL)
	const path = "/api/library/export/loras"
	type export struct{ Entries []library.Entry }
	read := func(f apitest.Fixture) []library.Entry {
		t.Helper()
		return apitest.ReadJSON[export](t, apitest.Request(t, f, "GET", path, "", nil, 200)).Entries
	}
	if got := read(from); got == nil || len(got) != 0 {
		t.Fatalf("an empty Library exports %v", got)
	}
	var many []library.Entry
	for i := range 501 {
		many = append(many, library.Entry{Kind: "loras", ID: fmt.Sprintf("ink-%03d", i), Name: fmt.Sprintf("Ink %d", i), Description: "Loose lines",
			Data: json.RawMessage(fmt.Sprintf(`{"base":"Qwen","strength":0.%d,"triggers":["ink"]}`, 1+i%9))})
	}
	if err := library.Import(t.Context(), from.DB, many); err != nil {
		t.Fatal(err)
	}
	saved := read(from)
	if len(saved) != len(many) {
		t.Fatalf("the export holds %d of %d records", len(saved), len(many))
	}
	saved = saved[:5]
	for _, e := range saved {
		e.Version, e.Review = 0, e.Reviewed != nil
		body, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		apitest.Request(t, to, "PUT", "/api/library/items/loras/"+e.ID, string(body), nil, 201).Body.Close()
	}
	got := read(to)
	for _, list := range [][]library.Entry{got, saved} {
		for i := range list {
			list[i].Version, list[i].SavedAt = 0, 0
		}
	}
	if !reflect.DeepEqual(got, saved) {
		t.Fatalf("saved elsewhere, the records are\n%+v\nnot\n%+v", got, saved)
	}
}
