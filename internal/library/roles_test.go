package library

import (
	"bytes"
	"database/sql"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestOnlyANameOrRoleDecidesWhatALoRADoes(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	err = Import(ctx, db, []Entry{
		{Kind: "loras", ID: "mira", Name: "Mira", Data: []byte(`{"tags":["realistic","detailed"],"triggers":["realistic skin"],"civitai":{"tags":["realistic","character"]}}`)},
		{Kind: "loras", ID: "civitai:1", Name: "Pony Realism Slider", Data: []byte(`{}`)},
		{Kind: "loras", ID: "civitai:2", Name: "Glow", Data: []byte(`{"role":"style","compareOnOff":true}`)},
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
	if k.Of("widen").Role != RoleEdit {
		t.Fatalf("a record's edit role should decide: %+v", k)
	}
	if k.Of("civitai:2").Name() != "Glow" || k.Of("soft_film-grain").Name() != "Soft Film Grain" {
		t.Fatalf("a LoRA is named by its record, else by its ID as words: %q, %q", k.Of("civitai:2").Name(), k.Of("soft_film-grain").Name())
	}
}

func TestTwoLoRAsDoingOneJobNeverStack(t *testing.T) {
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
