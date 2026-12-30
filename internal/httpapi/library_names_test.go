package httpapi_test

import (
	"database/sql"
	"fmt"
	"maps"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// TestFiltersListEachLibraryRecordOnce checks that saving Library records maps each old spelling to
// its record (a former profile ID behind "custom:", a LoRA's file name in any case, a former ID and
// another precision) and a cloud model as the old app spelt it, that a pool member is named by its
// pool, so Filters list each once, that what doesn't map to one thing stays as stored, and that
// LoRAs sharing a name are told apart by their base there and go by their name alone on an item.
func TestFiltersListEachLibraryRecordOnce(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := libraryStudio(t, upstream.URL)
	for i, item := range [][2]string{
		{radiancefake.PoolModel, "film-grain"}, {radiancefake.PoolOneCard, "Film-Grain.safetensors"}, {"custom:image-pool-fast", "grain-v1"},
		{"Unknown, " + radiancefake.PoolModel, "film-grain"}, {"custom:old-profile", "grain-v1"},
		{"Grok Imagine", "film-grain"}, {"grok-imagine-video-1.5, grok-imagine-image-quality", "film-grain"},
		{"Grok, chat-attachment", "film-grain"}, {"custom:video-grok-imagine-1.5-lite", "film-grain"}, {radiancefake.PoolModel + "-bf16", "film-grain"},
	} {
		apitest.Exec(t, f, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,'image',?,64,64,0,'image/png','a lighthouse',?,?)`,
			item[0]+".png", item[0], i+1)
		apitest.Exec(t, f, "INSERT INTO media_loras(media_id,account_id,name) VALUES ((SELECT max(id) FROM media),1,?)", item[1])
	}
	apitest.Exec(t, f, "INSERT INTO media_loras(media_id,account_id,name) VALUES ((SELECT max(id) FROM media),1,'film-grain-qwen')")
	apitest.Request(t, f, "PUT", "/api/library/items/models/"+radiancefake.PoolModel, `{"name":"Pool","data":{"kind":"image","aliases":["image-pool-fast"]}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/loras/film-grain", `{"name":"Film Grain","data":{"base":"Flux","family":"flux","aliases":["grain-v1"]}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/loras/film-grain-qwen", `{"name":"Film Grain","data":{"base":"Qwen","family":"qwen"}}`, nil, 201).Body.Close()
	var facets listing.GalleryFacets
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		facets = apitest.ReadJSON[listing.GalleryFacets](t, apitest.Request(t, f, "GET", "/api/gallery/filters", "", nil, 200))
		if len(facets.LoRAs) == 2 && facets.LoRAs[1].Label == "Film Grain (Qwen)" && len(facets.Models) == 7 && facets.Models[0].Count == 4 && facets.Models[6].Label == "Grok Imagine Video 1.5 Lite" {
			break
		}
	}
	if !slices.Equal(facets.LoRAs, []listing.FacetValue{{Value: "film-grain", Count: 10, Label: "Film Grain (Flux)"}, {Value: "film-grain-qwen", Count: 1, Label: "Film Grain (Qwen)"}}) || !slices.Equal(facets.Models, []listing.FacetValue{
		{Value: radiancefake.PoolModel, Count: 4, Label: "Pool"}, {Value: "Grok, chat-attachment", Count: 1, Label: "Grok, Chat Attachment"},
		{Value: "Unknown, " + radiancefake.PoolModel, Count: 1, Label: "Unknown, Pool"},
		{Value: "custom:old-profile", Count: 1, Label: "Custom Old Profile"}, {Value: "grok-imagine", Count: 1, Label: "Grok Imagine"},
		{Value: "grok-imagine-video-1.5, grok-imagine-image-quality", Count: 1, Label: "Grok Imagine Video 1.5, Grok Imagine Image Quality"},
		{Value: "grok-imagine-video-1.5-lite", Count: 1, Label: "Grok Imagine Video 1.5 Lite"},
	}) {
		t.Fatalf("facets: %+v %+v", facets.Models, facets.LoRAs)
	}
	var id int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT max(id) FROM media").Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	item := apitest.ReadJSON[items.Media](t, apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d", id), "", nil, 200))
	if !maps.Equal(item.LoRANames, map[string]string{"film-grain": "Film Grain", "film-grain-qwen": "Film Grain"}) {
		t.Fatalf("an item's LoRAs: %v", item.LoRANames)
	}
}
