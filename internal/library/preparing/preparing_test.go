package preparing

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestStepsFollowTheCard(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	card := func(id, steps string) string {
		return `{"id":"` + id + `","capabilities":{"video_generation":true` + steps + `}}`
	}
	still := `{"id":"still","capabilities":{"image_generation":true,"image_fixed_steps":4}}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"data":[` + card("fixed", `,"video_fixed_steps":9`) + `,` + card("ranged", `,"video_default_steps":30,"video_max_steps":50`) + `,` + card("silent", ``) + `,` + card("capped", `,"video_max_steps":6`) + `,` + still + `]}`))
	}))
	defer upstream.Close()
	db := librarytest.Store(t)
	var entries []records.Entry
	for _, id := range []string{"capped", "fixed", "ranged", "silent", "still"} {
		kind := "video"
		if id == "still" {
			kind = "image"
		}
		entries = append(entries, records.Entry{Kind: "models", ID: id, Name: id, Data: []byte(`{"kind":"` + kind + `","defaults":{"num_inference_steps":8}}`)})
	}
	if err := records.Import(ctx, db, entries); err != nil {
		t.Fatal(err)
	}
	s := New(core.New(plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")}))
	// The default a model shows is the step count prepare sends without one.
	models, err := s.Radiance.Catalogue(ctx, db.Models, accounts.Account{Access: accounts.Access{AllModels: true}})
	if err != nil {
		t.Fatal(err)
	}
	cards, err := modelrecords.Capabilities(ctx, db, models)
	if err != nil {
		t.Fatal(err)
	}
	if cards["capped"].DefaultSteps != 6 {
		t.Errorf("a record's default past the card's most shows the most that runs: %d", cards["capped"].DefaultSteps)
	}
	if cards["ranged"].DefaultSteps != 8 || cards["fixed"].DefaultSteps != 0 || cards["fixed"].FixedSteps != 9 {
		t.Errorf("ranged default %d, fixed default %d and fixed %d; want 8, 0 and 9",
			cards["ranged"].DefaultSteps, cards["fixed"].DefaultSteps, cards["fixed"].FixedSteps)
	}
	for _, c := range []struct{ model, request, want string }{
		{"fixed", `{"prompt":"x"}`, ``},
		{"fixed", `{"prompt":"x","num_inference_steps":20}`, ``},
		{"ranged", `{"prompt":"x","num_inference_steps":80}`, `50`},
		{"ranged", `{"prompt":"x"}`, `8`},
		{"silent", `{"prompt":"x","num_inference_steps":80}`, `80`},
		{"silent", `{"prompt":"x"}`, `8`},
		{"still", `{"prompt":"x","num_inference_steps":20}`, ``},
		{"still", `{"prompt":"x"}`, ``},
	} {
		params := map[string]json.RawMessage{}
		if err := json.Unmarshal([]byte(c.request), &params); err != nil {
			t.Fatal(err)
		}
		if err := s.Prepare(ctx, accounts.Account{Access: accounts.Access{AllModels: true}}, &jobs.Job{Kind: kindOf(c.model), Model: c.model}, params); err != nil {
			t.Fatal(err)
		}
		if got := string(params["num_inference_steps"]); got != c.want {
			t.Errorf("%s %s: steps %q, want %q", c.model, c.request, got, c.want)
		}
	}
}

func kindOf(model string) string {
	if model == "still" {
		return "image"
	}
	return "video"
}
