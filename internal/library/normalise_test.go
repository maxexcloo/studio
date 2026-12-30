package library

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestMatchMapsOnlyWhatOneThingNames(t *testing.T) {
	t.Parallel()
	c := catalogue{known: map[string]map[string]bool{}, aliases: map[string]map[string]string{}, runs: map[string]string{}}
	for _, id := range []string{"minimax-h3-image-2step-iq8r", "qwen-image", "qwen-image-iq8r", "qwen-image-bf16", "flux-bf16", "flux-iq8r", "ltx_2",
		"harbour-turbo-v2.0-iq8r", "harbour-base-bf16dit"} {
		c.add("model", id)
	}
	c.runs["qwen-image-iq8r"], c.runs["qwen-image-bf16"] = "qwen-image", "qwen-image"
	c.alias("model", "lighthouse-old", "qwen-image")
	c.add("lora", "film-grain")
	c.add("lora", "lantern-glow_000002000")
	c.add("guide", "lighthouse_image")
	c.add("guide", "lighthouse-turbo-iq8r")
	for id, want := range map[string]string{
		"minimax-h3-image-2step-iq8r":          "",                            // current
		"minimax-h3-image-2step-i8":            "minimax-h3-image-2step-iq8r", // the one current variant
		"Minimax_H3_Image_2step_Q8":            "minimax-h3-image-2step-iq8r",
		"qwen-image-i8":                        "qwen-image", // every variant is the pool's
		"flux-i8":                              "",           // two variants: never guess
		"lighthouse-old":                       "qwen-image", // a record's alias
		"LTX-2":                                "ltx_2",      // case and separators
		"grok":                                 "grok-imagine",
		"video-grok-imagine-1.5":               "grok-imagine-video-1.5",
		"qwen-image-i8, qwen-image":            "qwen-image",
		"qwen-image-i8, gone":                  "",
		"flux-i8,qwen-image":                   "",
		"gone":                                 "",
		"cloud/glm-flash":                      "",
		"local/LTX-2":                          "ltx_2",
		"Harbour Turbo V2.0 (IQ8R)":            "harbour-turbo-v2.0-iq8r", // a display name
		"Harbour_Turbo_V2.0_NVFP4.safetensors": "harbour-turbo-v2.0-iq8r",
		"custom:bento-image-harbour-base-int8-convrot-generation": "harbour-base-bf16dit", // an old profile
		"custom:image-harbour-base-fast-comfyui":                  "harbour-base-bf16dit",
		"harbour-turbo":                                           "", // another edition stays
		"harbour":                                                 "",
	} {
		if got := c.match("model", id); got != want {
			t.Errorf("%s: %q, want %q", id, got, want)
		}
	}
	for kind, ids := range map[string]map[string]string{
		"lora": {
			"custom:Film_Grain.safetensors": "film-grain",
			"Film_Grain:0.6":                "film-grain:0.6", // a request's strength stays
			"film-grain:0.6":                "",               // current
			"lantern-glow:-1.5":             "lantern-glow_000002000:-1.5",
			"film-grain-iq8r":               "", // a LoRA has no weights to set aside
		},
		"guide": {
			"legacy:lighthouse-image": "lighthouse_image",
			"legacy:lighthouse-turbo": "lighthouse-turbo-iq8r",
			"legacy:_notes":           "",
		},
	} {
		for id, want := range ids {
			if got := c.match(kind, id); got != want {
				t.Errorf("%s %s: %q, want %q", kind, id, got, want)
			}
		}
	}
}

func TestNormaliseRewritesOrphansOncePerCatalogue(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	cards := `{"data":[{"id":"lighthouse-iq8r"},{"id":"harbour-bf16"},{"id":"harbour-iq8r"}]}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(cards)) }))
	defer upstream.Close()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := Import(ctx, db, []Entry{{Kind: "loras", ID: "film-grain", Name: "Film Grain", Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
	account, err := db.Accounts.Account(ctx, "normalise", "Normalise")
	if err != nil {
		t.Fatal(err)
	}
	add := func(model string) items.Media {
		m := items.Media{AccountID: account.ID, Kind: "image", Path: model + ".png", Width: 64, Height: 64, MIME: "image/png", Prompt: "a rowboat",
			Model: model, Settings: provenance.Settings{LoRAs: []provenance.LoRA{{Name: "Film_Grain.safetensors", Strength: 1}}}}
		if _, err := db.Items.IngestMedia(ctx, m.Path, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	moved, kept := add("lighthouse-i8"), add("harbour-i8")
	l := library{Services: plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")}}
	c, err := l.catalogue(ctx)
	if err != nil {
		t.Fatal(err)
	}

	preview, err := l.normalise(ctx, c, false)
	if err != nil || len(preview.Mapped) != 2 || len(preview.Orphaned) != 1 || preview.Orphaned[0].From != "harbour-i8" {
		t.Fatalf("preview: %+v %v", preview, err)
	}
	if read, _ := db.Items.Media(ctx, account.ID, moved.ID); read.Model != "lighthouse-i8" {
		t.Fatalf("a preview changed %q", read.Model)
	}

	l.normaliseOnStart(ctx)
	read, err := db.Items.Media(ctx, account.ID, moved.ID)
	if err != nil || read.Model != "lighthouse-iq8r" || read.Settings.LoRAs[0].Name != "film-grain" || read.LoRANames["film-grain"] != "Film Grain" {
		t.Fatalf("moved: %+v %v", read, err)
	}
	if read, _ := db.Items.Media(ctx, account.ID, kept.ID); read.Model != "harbour-i8" || read.ModelName != radiance.ModelName("harbour-i8") {
		t.Fatalf("an ambiguous ID changed or wasn't read as words: %q %q", read.Model, read.ModelName)
	}

	// The same catalogue doesn't run again: a spelling stored since stays until it changes.
	late := add("lighthouse-q8")
	l.normaliseOnStart(ctx)
	if read, _ := db.Items.Media(ctx, account.ID, late.ID); read.Model != "lighthouse-q8" {
		t.Fatalf("ran again for the same catalogue: %q", read.Model)
	}
	cards = `{"data":[{"id":"lighthouse-iq8r"},{"id":"harbour-iq8r"}]}`
	l.Radiance.InvalidateModels()
	l.normaliseOnStart(ctx)
	for id, want := range map[int64]string{late.ID: "lighthouse-iq8r", kept.ID: "harbour-iq8r"} {
		if read, _ := db.Items.Media(ctx, account.ID, id); read.Model != want {
			t.Fatalf("after the catalogue changed: %q, want %q", read.Model, want)
		}
	}
	// A text server that is down leaves its models out of the list, so nothing maps until it answers.
	missing := add("harbour-q8")
	down := httptest.NewServer(http.NotFoundHandler())
	defer down.Close()
	l.Radiance.WithTextServer(down.URL, "")
	if l.tidy(ctx) {
		t.Fatal("tidied without the text server's models")
	}
	if read, _ := db.Items.Media(ctx, account.ID, missing.ID); read.Model != "harbour-q8" {
		t.Fatalf("without the text server's models: %q", read.Model)
	}
	var loras int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM media_loras WHERE name='film-grain'").Scan(&loras)
	}); err != nil || loras != 3 {
		t.Fatalf("media_loras: %d %v", loras, err)
	}
}
