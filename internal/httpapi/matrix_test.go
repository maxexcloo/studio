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

// Trying LoRAs or models on an item compares them beside it, running only what is new.
func TestAComparisonShowsTheOriginalBesideItsVariants(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	item := generated(t, f, "a gum tree")
	const url = "/api/plugins/compare/comparisons"
	run := apitest.ReadJSON[struct {
		ID     int64
		JobIDs []int64
	}](t, apitest.Request(t, f, "POST", url, fmt.Sprintf(`{"prompt":"a gum tree","sourceId":%d,"mediaIds":[%d],"variants":[{"kind":"image","model":%q,"label":"Ink"}]}`,
		item.ID, item.ID, radiancefake.InpaintModel), nil, 202))
	got := apitest.ReadJSON[struct {
		Variants []struct {
			Position     int
			Label, Model string
			JobID        *int64
			Media        []struct{ ID int64 }
		}
	}](t, apitest.Request(t, f, "GET", fmt.Sprint(url, "/", run.ID), "", nil, 200))
	if len(run.JobIDs) != 1 || len(got.Variants) != 2 || got.Variants[0].JobID != nil || len(got.Variants[0].Media) != 1 || got.Variants[0].Media[0].ID != item.ID ||
		got.Variants[1].Position != 1 || got.Variants[1].Label != "Ink" || got.Variants[1].JobID == nil {
		t.Fatalf("the original beside its variant: %+v %+v", run, got)
	}
	apitest.Request(t, f, "POST", url, fmt.Sprintf(`{"prompt":"a gum tree","mediaIds":[%d],"variants":[{"kind":"video","model":%q}]}`, item.ID, radiancefake.VideoModel), nil, 400).Body.Close()
}

// An edit or animation runs with the LoRAs its menu names.
func TestEditAndAnimateRunTheLoRAsNamed(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	item := generated(t, f, "a gum tree")
	type queued struct{ Jobs []struct{ ID int64 } }
	edited := apitest.ReadJSON[queued](t, apitest.Request(t, f, "POST", "/api/plugins/chat/edit", fmt.Sprintf(
		`{"id":%d,"model":"fixture-chat","loras":[{"name":%q,"strength":0.8}],"change":"fixture:reply {\"prompt\":\"a gum tree at dusk\"}"}`, item.ID, radiancefake.Adapter), nil, 202))
	animated := apitest.ReadJSON[queued](t, apitest.Request(t, f, "POST", "/api/plugins/chat/animate", fmt.Sprintf(
		`{"ids":[%d],"model":"fixture-chat","generationModel":%q,"loras":[{"name":%q,"strength":0.8}],"prompt":"the branches sway"}`, item.ID, radiancefake.VideoModel, radiancefake.Adapter), nil, 202))
	for _, job := range []int64{edited.Jobs[0].ID, animated.Jobs[0].ID} {
		if got, want := string(apitest.RequestOf(t, f, job)["loras"]), fmt.Sprintf(`["%s:0.8"]`, radiancefake.Adapter); got != want {
			t.Errorf("job %d ran %s, want %s", job, got, want)
		}
	}
}
