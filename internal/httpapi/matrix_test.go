package httpapi_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A scouted matrix makes two images on each model, holds the rest without a job, and makes only the
// rest of the models chosen.
func TestAMatrixHoldsTheRestUntilItsModelsAreChosen(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	const url = "/api/plugins/compare/comparisons"
	type submission struct {
		ID     int64
		JobIDs []int64
	}
	type comparison struct {
		Variants []struct {
			Position              int
			Model, Prompt, Status string
			Seed                  int64
			JobID                 *int64
		}
	}
	run := apitest.ReadJSON[submission](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(
		`{"prompt":"","matrix":{"base":{"kind":"image","model":""},"prompts":["a gum tree","a wattle","a banksia"],"models":[%q,%q],"scout":true}}`,
		radiancefake.ImageModel, radiancefake.ColdModel), nil, 202))
	path := fmt.Sprint(url, "/", run.ID)
	read := func() comparison {
		t.Helper()
		return apitest.ReadJSON[comparison](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	}
	held := func(c comparison) (n int) {
		for _, v := range c.Variants {
			if v.Status == "held" {
				n++
				if v.JobID != nil {
					t.Fatalf("a held image has a job: %+v", v)
				}
			}
		}
		return n
	}
	first := read()
	if len(run.JobIDs) != 4 || len(first.Variants) != 6 || held(first) != 2 {
		t.Fatalf("scout round: %+v %+v", run, first)
	}
	if a, b := first.Variants[0], first.Variants[1]; a.Prompt != "a gum tree" || a.Prompt != b.Prompt || a.Seed != b.Seed || a.Model == b.Model {
		t.Fatalf("the models don't share a prompt and seed: %+v", first)
	}
	apitest.Request(t, f, "POST", path+"/variants/4/retry", "", nil, 404).Body.Close()
	apitest.Request(t, f, "POST", path+"/continue", `{"models":["missing"]}`, nil, 400).Body.Close()

	rest := apitest.ReadJSON[submission](t, apitest.Request(t, f, "POST", path+"/continue", fmt.Sprintf(`{"models":[%q]}`, radiancefake.ColdModel), nil, 202))
	after := read()
	if len(rest.JobIDs) != 1 || len(after.Variants) != 5 || held(after) != 0 {
		t.Fatalf("continued: %+v %+v", rest, after)
	}
	if last := after.Variants[4]; last.Position != 4 || last.Model != radiancefake.ColdModel || last.Prompt != "a banksia" {
		t.Fatalf("the rest of the chosen model: %+v", last)
	}
	apitest.Request(t, f, "POST", path+"/continue", `{"models":[]}`, nil, 409).Body.Close()
}

// An archived comparison leaves the gallery's list for the archive's, until it is restored.
func TestTheArchiveListsOnlyArchivedComparisons(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	const url = "/api/plugins/compare/comparisons"
	type named struct{ ID int64 }
	run := func() int64 {
		return apitest.ReadJSON[named](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(
			`{"prompt":"a gum tree","vary":{"axis":"seed","values":[1,2],"base":{"kind":"image","model":%q}}}`, radiancefake.ImageModel), nil, 202)).ID
	}
	archive := func() (ids []int64) {
		t.Helper()
		type page struct{ Comparisons []named }
		for _, c := range apitest.ReadJSON[page](t, apitest.Request(t, f, "GET", "/api/plugins/compare/archive", "", nil, 200)).Comparisons {
			ids = append(ids, c.ID)
		}
		return ids
	}
	run()
	gone := fmt.Sprint(url, "/", run())
	if got := archive(); len(got) != 0 {
		t.Fatalf("archived already: %v", got)
	}
	apitest.Request(t, f, "DELETE", gone, "", nil, 204).Body.Close()
	if got := archive(); len(got) != 1 || fmt.Sprint(url, "/", got[0]) != gone {
		t.Fatalf("archive: %v, want %s", got, gone)
	}
	apitest.Request(t, f, "POST", gone+"/restore", "", nil, 204).Body.Close()
	if got := archive(); len(got) != 0 {
		t.Fatalf("restored but archived: %v", got)
	}
}
