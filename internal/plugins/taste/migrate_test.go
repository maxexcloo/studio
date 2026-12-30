package taste

import (
	"database/sql"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/migrations"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// The old profile's writers received, per area, these lines; after the move to Likes, Dislikes and
// never-marked Dislikes each area still on receives the same information, and an area off still
// receives only what must never appear.
func TestLikesAndDislikesKeepWhatWritersReceived(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := db.MigratePlugin(ctx, "taste", testsqlite.MigrationsBefore(t, migrations.Files, "007")); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?, ?)`, a.ID, `{"notes":"Warm palettes\nSoft light",
			"favourites":{"words":["lantern"],"models":["alpha"],"loras":["ink"],"shapes":["0.67"],"tags":["red dress"]},
			"less":{"words":["clutter"],"models":["beta"],"loras":[],"shapes":["1.78"],"tags":null},
			"exclusions":["Clown","neon"],
			"areas":{"dream":{"taste":true,"guidance":"Keep it calm"},"suggestions":{"taste":true,"guidance":""},
				"writing":{"taste":true,"guidance":"Keep it short"},"chats":{"taste":false,"guidance":""}}}`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "taste", migrations.Files); err != nil {
		t.Fatal(err)
	}

	shared := []string{"More of: lantern, red dress", "Favorite models: alpha", "Favorite LoRAs: ink",
		"Favorite shapes: Portrait", "Less of: clutter", "Use these models less: beta",
		"Use these shapes less: Landscape", "Never include these or anything equivalent, not even negated: Clown, neon"}
	s := newService(plugin.Services{Store: db}, nil)
	for _, c := range []struct {
		area string
		on   bool
		want []string
	}{
		{"dream", true, append([]string{"Warm palettes\nSoft light", "Dream guidance: Keep it calm"}, shared...)},
		{"writing", true, append([]string{"Warm palettes\nSoft light", "Prompt writing guidance: Keep it short"}, shared...)},
		{"suggestions", true, append([]string{"Warm palettes\nSoft light"}, shared...)},
		{"chats", false, []string{"Never include these or anything equivalent, not even negated: Clown, neon"}},
	} {
		steering, err := s.learnt.Steering(ctx, a.ID, c.area)
		if err != nil {
			t.Fatal(err)
		}
		lines := steering.Lines()
		text := strings.Join(lines, "\n")
		for _, want := range c.want {
			if !strings.Contains(text, want) {
				t.Errorf("%s writers lost %q:\n%s", c.area, want, text)
			}
		}
		if steering.On != c.on || !c.on && len(lines) != 1 {
			t.Errorf("%s switch not kept: on=%v %q", c.area, steering.On, lines)
		}
	}
	p, err := s.learnt.Steering(ctx, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(p.Phrases(), []string{"Clown", "neon"}) || len(p.Likes.Refs) != 5 || len(p.Dislikes.Refs) != 3 || p.Shapes["portrait"] != 1 {
		t.Fatalf("picks or exclusions not kept: %+v", p)
	}
}
