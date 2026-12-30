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
