package httpapi_test

import (
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// TestFiltersListEachLibraryRecordOnce checks that the Library names a pool member by its pool and
// a LoRA's file name and former id by its record, so Filters list each once.
func TestFiltersListEachLibraryRecordOnce(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	for i, item := range [][2]string{{radiancefake.PoolModel, "film-grain"}, {radiancefake.PoolOneCard, "film-grain.safetensors"}, {"custom:old-profile", "grain-v1"}} {
		exec(t, f, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,'image',?,64,64,0,'image/png','a lighthouse',?,?)`,
			item[0]+".png", item[0], i+1)
		exec(t, f, "INSERT INTO media_loras(media_id,account_id,name) VALUES (last_insert_rowid(),1,?)", item[1])
	}
	request(t, f, "PUT", "/api/plugins/library/items/loras/film-grain", `{"name":"Film Grain","data":{"family":"flux","aliases":["grain-v1"]}}`, nil, 201).Body.Close()
	var facets store.GalleryFacets
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		facets = readJSON[store.GalleryFacets](t, request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
		if len(facets.LoRAs) == 1 && len(facets.Models) == 2 {
			break
		}
	}
	if len(facets.LoRAs) != 1 || facets.LoRAs[0] != (store.FacetValue{Value: "film-grain", Count: 3, Label: "Film Grain"}) ||
		len(facets.Models) != 2 || facets.Models[0].Value != radiancefake.PoolModel || facets.Models[0].Count != 2 || facets.Models[0].Label == "" ||
		facets.Models[1] != (store.FacetValue{Value: "custom:old-profile", Count: 1, Label: "custom:old-profile"}) {
		t.Fatalf("facets: %+v %+v", facets.Models, facets.LoRAs)
	}
}
