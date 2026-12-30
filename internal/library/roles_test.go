package library

import (
	"bytes"
	"database/sql"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestOnlyANameOrRoleDecidesWhatALoRADoes(t *testing.T) {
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
	err = records.Import(ctx, db, []records.Entry{
		{Kind: "loras", ID: "mira", Name: "Mira", Data: []byte(`{"tags":["realistic","detailed"],"triggers":["realistic skin"],"civitai":{"tags":["realistic","character"]}}`)},
		{Kind: "loras", ID: "civitai:1", Name: "Pony Realism Slider", Data: []byte(`{}`)},
		{Kind: "loras", ID: "civitai:2", Name: "Glow", Data: []byte(`{"role":"style","compareOnOff":true}`)},
		{Kind: "loras", ID: "slide", Name: "Slide", Data: []byte(`{"strength":18,"strengthRange":[-20,20]}`)},
		{Kind: "loras", ID: "widen", Name: "Widen", Data: []byte(`{"role":"edit"}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	var k LoRAs
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k, err = ReadLoRAs(ctx, tx); return err }); err != nil {
		t.Fatal(err)
	}
	if k.Of("mira").Role != RoleCharacter || k.Of("civitai:1").Role != RoleEnhancer || !k.Of("civitai:1").OnOff {
		t.Fatalf("a LoRA tagged realistic is no enhancer but Civitai's character tag marks a character, and one named Realism is an enhancer: %+v", k)
	}
	if k.Of("civitai:2").Role != RoleStyle || !k.Of("civitai:2").OnOff || k.Of("sdxl_lightning_4step").Role != RoleSpeed {
		t.Fatalf("a record's role and Compare as On/Off should decide, and a name should say speed: %+v", k)
	}
	if low, high := k.Of("slide").Range(); low != -maxStrength || high != maxStrength || k.Of("slide").Strength != maxStrength {
		t.Fatalf("a record's strengths past what Radiance applies should be held to it: %+v", k.Of("slide"))
	}
	if k.Of("widen").Role != RoleEdit {
		t.Fatalf("a record's edit role should decide: %+v", k)
	}
	if k.Of("slow_motion_v2").Role != RoleMotion || k.Of("camera_movement").Role != RoleMotion || !k.Of("mira").Leads() || k.Of("widen").Known() || k.Of("slow_motion_v2").Leads() {
		t.Fatalf("a name should say motion, and only a LoRA the Library describes leads: %+v", k)
	}
	if k.Name("civitai:2") != "Glow" || k.Name("soft_film-grain") != "Soft Film Grain" {
		t.Fatalf("a LoRA is named by its record, else by its ID as words: %q, %q", k.Name("civitai:2"), k.Name("soft_film-grain"))
	}
}

func TestTwoLoRAsDoingOneJobNeverStack(t *testing.T) {
	t.Parallel()
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	k := LoRAs{"ana": {Role: RoleCharacter, names: []string{"ana", "Ana"}}}
	got := k.Combine([]string{"skin_realism", "ink", "photorealistic_v2", "ana"}, "a woman in fog", nil)
	if !slices.Equal(got, []string{"skin_realism", "ink"}) {
		t.Fatalf("one realism LoRA, and no unasked character should stay: %v", got)
	}
	for _, reason := range []string{"skin_realism already does its job (enhancer)", "a character the prompt doesn't ask for"} {
		if !strings.Contains(logs.String(), reason) {
			t.Errorf("the skip should be logged with its reason %q: %s", reason, logs.String())
		}
	}
	if got := k.Combine([]string{"ana"}, "ana in fog", nil); len(got) != 1 {
		t.Fatalf("a character the prompt names should stay: %v", got)
	}
}

// A model reads the same in pickers, the gallery and the queue: its record's name over its card's.
func TestModelNameIsTheRecordsThenTheCards(t *testing.T) {
	t.Parallel()
	card := radiance.Model{ID: "harbour-i8"}
	card.Metadata.Name = "Harbour Card"
	for saved, want := range map[string]string{"Harbour": "Harbour", "": "Harbour Card"} {
		if got := ModelName(card, saved); got != want {
			t.Errorf("saved %q: %q, want %q", saved, got, want)
		}
	}
	if got := ModelName(radiance.Model{ID: "harbour-i8"}, ""); got != radiance.ModelName("harbour-i8") {
		t.Errorf("unnamed model: %q", got)
	}
}
