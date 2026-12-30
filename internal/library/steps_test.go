package library

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/testsqlite"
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
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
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
	l := library{Service: core.New(plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")})}
	// The default a model shows is the step count prepare sends without one.
	models, err := l.Radiance.Catalogue(ctx, db.Models, accounts.Account{Access: accounts.Access{AllModels: true}})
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
		if err := l.prepare(ctx, accounts.Account{Access: accounts.Access{AllModels: true}}, &jobs.Job{Kind: kindOf(c.model), Model: c.model}, params); err != nil {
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

func TestAudioModelValidationAndLoraConflict(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	validAudio := records.Entry{Kind: "models", ID: "tts-1", Name: "TTS", Data: json.RawMessage(`{"kind":"audio","defaults":{"seconds":10,"voice":"nova","instructions":"calm","seed":42}}`)}
	if err := validate(&validAudio); err != nil {
		t.Fatalf("valid audio model rejected: %v", err)
	}
	upscaled := records.Entry{Kind: "models", ID: "clip", Name: "Clip", Data: json.RawMessage(`{"kind":"video","defaults":{"latent_upscale":2,"upscale_refine_steps":3}}`)}
	if err := validate(&upscaled); err != nil {
		t.Fatalf("a video model's latent upscale rejected: %v", err)
	}
	for _, bad := range []string{
		`{"kind":"audio","defaults":{"size":"1024x1024"}}`,
		`{"kind":"audio","defaults":{"sampler":"euler"}}`,
		`{"kind":"audio","defaults":{"output_format":"png"}}`,
		`{"kind":"image","defaults":{"voice":"nova"}}`,
		`{"kind":"chat","defaults":{"seed":1}}`,
	} {
		e := records.Entry{Kind: "models", ID: "m", Name: "M", Data: json.RawMessage(bad)}
		if err := validate(&e); err == nil {
			t.Errorf("invalid model defaults accepted: %s", bad)
		}
	}
	admin := accounts.Account{Role: accounts.Administrator, Access: accounts.Access{AllModels: true, Features: map[string]bool{"loras": true}}}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(409)
		w.Write([]byte(`{"error":{"message":"internal conflict detail: parked slot 3"}}`))
	}))
	defer upstream.Close()
	c := core.New(plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")})
	l := library{Service: c, loras: loras.New(c, nil)}
	for _, call := range []struct {
		url     string
		handler func(http.ResponseWriter, *http.Request, accounts.Account)
	}{
		{"/loras?model=m", plugin.Handle(l.loras.List).Serve},
		{"/loras/info?model=m&id=a", plugin.Handle(l.loras.Info).Serve},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", call.url, nil)
		call.handler(w, r, admin)
		if w.Code != 409 || strings.Contains(w.Body.String(), "parked slot 3") {
			t.Fatalf("%s: got %d %s", call.url, w.Code, w.Body.String())
		}
	}
}
