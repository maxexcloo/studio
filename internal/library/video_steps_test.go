package library

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestVideoStepsFollowTheCard(t *testing.T) {
	ctx := t.Context()
	card := func(id, steps string) string {
		return `{"id":"` + id + `","capabilities":{"video_generation":true` + steps + `}}`
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"data":[` + card("fixed", `,"video_fixed_steps":9`) + `,` + card("ranged", `,"video_default_steps":30,"video_max_steps":50`) + `,` + card("silent", ``) + `]}`))
	}))
	defer upstream.Close()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var entries []Entry
	for _, id := range []string{"fixed", "ranged", "silent"} {
		entries = append(entries, Entry{Kind: "models", ID: id, Name: id, Data: []byte(`{"kind":"video","defaults":{"num_inference_steps":8}}`)})
	}
	if err := Import(ctx, db, entries); err != nil {
		t.Fatal(err)
	}
	l := library{Services: plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")}}
	for _, c := range []struct{ model, request, want string }{
		{"fixed", `{"prompt":"x"}`, ``},
		{"fixed", `{"prompt":"x","num_inference_steps":20}`, ``},
		{"ranged", `{"prompt":"x","num_inference_steps":80}`, `50`},
		{"ranged", `{"prompt":"x"}`, `8`},
		{"silent", `{"prompt":"x","num_inference_steps":80}`, `80`},
		{"silent", `{"prompt":"x"}`, `8`},
	} {
		params := map[string]json.RawMessage{}
		if err := json.Unmarshal([]byte(c.request), &params); err != nil {
			t.Fatal(err)
		}
		if err := l.prepare(ctx, store.Account{Access: store.Access{AllModels: true}}, &store.Job{Kind: "video", Model: c.model}, params); err != nil {
			t.Fatal(err)
		}
		if got := string(params["num_inference_steps"]); got != c.want {
			t.Errorf("%s %s: steps %q, want %q", c.model, c.request, got, c.want)
		}
	}
}
