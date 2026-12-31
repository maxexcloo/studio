package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// An administrator's restore keeps a reviewed template reviewed; one sent without review, as Chat's
// is, leaves it Changed.
func TestRestoringATemplateKeepsItsReviewWhereAsked(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	record := apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "GET", "/api/library/items/styles/improve:tidy", "", nil, 200))
	restore := func(review bool) records.Entry {
		record = apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "POST", "/api/library/templates/restore/improve:tidy",
			fmt.Sprintf(`{"version":%d,"review":%t}`, record.Version, review), nil, 200))
		return record
	}
	if kept := restore(true); kept.Reviewed == nil || kept.Reviewed.Changed {
		t.Fatalf("restored with review: %+v", kept.Reviewed)
	}
	if left := restore(false); left.Reviewed == nil || !left.Reviewed.Changed {
		t.Fatalf("restored without review: %+v", left.Reviewed)
	}
}

// A renamed record can be behind the history another record left under its ID, which a save must go past.
func TestARecordBehindItsHistorySavesPastIt(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	item := "/api/library/items/guides/lantern"
	apitest.Request(t, f, "PUT", item, `{"name":"Lantern","data":{"text":"First"}}`, nil, 201).Body.Close()
	apitest.Exec(t, f, `INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at)
		VALUES (0,'guides','lantern','Lantern','','{"text":"Earlier"}',0,2,1),(0,'guides','lantern','Lantern','','{"text":"Later"}',0,4,2)`)
	saved := apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "PUT", item, `{"name":"Lantern","version":1,"data":{"text":"Second"}}`, nil, 200))
	if saved.Version != 5 {
		t.Errorf("saved as version %d, not after the 4 its history holds", saved.Version)
	}
	apitest.Request(t, f, "PUT", item, `{"name":"Lantern","version":1,"data":{"text":"Stale"}}`, nil, 409).Body.Close()

	apitest.Exec(t, f, `UPDATE library_item_versions SET version=8 WHERE kind='guides' AND id='lantern' AND version=4`)
	if err := records.Import(t.Context(), f.DB, []records.Entry{{Kind: "guides", ID: "lantern", Name: "Lantern", Data: []byte(`{"text":"Third"}`)}}); err != nil {
		t.Fatal(err)
	}
	if imported := apitest.ReadJSON[records.Entry](t, apitest.Request(t, f, "GET", item, "", nil, 200)); imported.Version != 9 {
		t.Errorf("imported as version %d, not after the 8 its history holds", imported.Version)
	}
}
