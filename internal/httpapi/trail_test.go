package httpapi_test

import (
	"net/http/httptest"
	"strings"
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
	latest := readJSON[struct {
		Items []struct {
			OriginRef string `json:"originRef"`
		} `json:"items"`
	}](t, request(t, f, "GET", "/api/media?origin-ref-prefix=trail:&limit=1", "", nil, 200))
	if len(latest.Items) != 1 || latest.Items[0].OriginRef != "trail:t1" {
		t.Fatalf("the latest trail: %+v", latest.Items)
	}
}

func TestATrailsRunIsOneStepOfItsOwnPrompts(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")

	var set int64
	for _, prompt := range []string{"a blue apple in snow", "a blue apple at dusk"} {
		request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"`+prompt+`"},"trail":"trail:t1","run":"vary:r1"}`, nil, 202).Body.Close()
		made, err := f.db.Media(t.Context(), 1, doneResult(t, events))
		if err != nil || made.OriginRef != "trail:t1" || made.Prompt != prompt || made.SetID == nil {
			t.Fatalf("the variation's result: %+v %v", made, err)
		}
		if set != 0 && *made.SetID != set {
			t.Fatalf("the variation joined set %d, not %d", *made.SetID, set)
		}
		set = *made.SetID
	}
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a blue apple"},"run":"`+strings.Repeat("r", 65)+`"}`, nil, 400).Body.Close()
}
