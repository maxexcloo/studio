package library

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func TestVideoModelsTakeStepsOnlyWhenTheRequestSetsThem(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, kind := range []string{"image", "video"} {
			data := json.RawMessage(`{"kind":"` + kind + `","defaults":{"num_inference_steps":8,"size":"512x512"}}`)
			if _, err := save(ctx, tx, Entry{Kind: modelKind, ID: kind + "-model", Name: kind, Data: data}, 0); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	l := library{Services: plugin.Services{Store: db}}
	prepared := func(kind string, set string) map[string]json.RawMessage {
		params := map[string]json.RawMessage{}
		if set != "" {
			params["num_inference_steps"] = json.RawMessage(set)
		}
		job := &store.Job{Kind: kind, Model: kind + "-model"}
		if err := l.prepare(ctx, store.Account{}, job, params); err != nil {
			t.Fatal(err)
		}
		return params
	}
	if got := string(prepared("image", "")["num_inference_steps"]); got != "8" {
		t.Fatalf("image steps %q, want the Library default 8", got)
	}
	if got, has := prepared("video", "")["num_inference_steps"]; has {
		t.Fatalf("video got steps %s from Library defaults", got)
	}
	if got := string(prepared("video", "6")["num_inference_steps"]); got != "6" {
		t.Fatalf("video steps %q, want the request's 6", got)
	}
	if got := string(prepared("video", "")["size"]); got != `"512x512"` {
		t.Fatalf("video size %q, want its Library default", got)
	}
}
