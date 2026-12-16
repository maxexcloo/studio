package httpapi_test

import (
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestATrailedJobsResultsListAsTheTrailsStep(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")

	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a blue apple"},"trail":"trail:t1"}`, nil, 202).Body.Close()
	made, err := f.db.Media(t.Context(), 1, doneResult(t, events))
	if err != nil || made.Origin != "composer" || made.OriginRef != "trail:t1" || made.SetID == nil {
		t.Fatalf("the trail's result: %+v %v", made, err)
	}
	sets := readJSON[struct {
		Items []struct {
			ID int64 `json:"id"`
		} `json:"items"`
	}](t, request(t, f, "GET", "/api/sets?origin-ref=trail:t1", "", nil, 200))
	if len(sets.Items) != 1 || sets.Items[0].ID != *made.SetID {
		t.Fatalf("the trail's steps: %+v", sets.Items)
	}
}
