package preferences

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/migrations"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// migrated is a profile stored before a migration, as every migration leaves it.
func migrated(t *testing.T, before, profile string) Preferences {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := db.MigratePlugin(ctx, "taste", testsqlite.MigrationsBefore(t, migrations.Files, before)); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?, ?)`, a.ID, profile)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "taste", migrations.Files); err != nil {
		t.Fatal(err)
	}
	var p Preferences
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = Read(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return p
}

// Stored ratio shapes become their orientations, merged, a shape both liked and disliked staying liked.
func TestShapesBecomeOrientations(t *testing.T) {
	t.Parallel()
	p := migrated(t, "016", `{"likes":{"text":"Calm","refs":[
		{"kind":"shapes","id":"0.67"},{"kind":"words","id":"lantern"},{"kind":"shapes","id":"0.8"},{"kind":"shapes","id":"1.05"}]},
		"dislikes":{"text":"","refs":[{"kind":"shapes","id":"1.78"},{"kind":"shapes","id":"1.5","never":true},{"kind":"shapes","id":"0.56"},{"kind":"models","id":"beta"}]},
		"areas":["dream"]}`)
	if fmt.Sprint(p.Likes.Refs) != "[{shapes portrait false false} {words lantern false false} {shapes square false false}]" ||
		fmt.Sprint(p.Dislikes.Refs) != "[{shapes landscape true false} {models beta false false}]" || p.Likes.Text != "Calm" || fmt.Sprint(p.Areas) != "[dream]" {
		t.Fatalf("shapes not converted to orientations: %+v", p)
	}
}

func TestResolutionTiersBecomeGalleryBands(t *testing.T) {
	t.Parallel()
	p := migrated(t, "017", `{"likes":{"text":"Calm","refs":[
		{"kind":"resolutions","id":"0.5k"},{"kind":"words","id":"lantern"},{"kind":"resolutions","id":"1k"},{"kind":"resolutions","id":"2k"}]},
		"dislikes":{"text":"","refs":[{"kind":"resolutions","id":"720p"},{"kind":"resolutions","id":"1.5k","never":true},{"kind":"resolutions","id":"1080p"},
			{"kind":"resolutions","id":"480p"},{"kind":"models","id":"beta"}]},
		"areas":["dream"]}`)
	if fmt.Sprint(p.Likes.Refs) != "[{resolutions up-to-1k false false} {words lantern false false} {resolutions 1.5k-2k false false}]" ||
		fmt.Sprint(p.Dislikes.Refs) != "[{resolutions 1k-1.5k true false} {models beta false false}]" || p.Likes.Text != "Calm" || fmt.Sprint(p.Areas) != "[dream]" {
		t.Fatalf("resolution tiers not converted to the gallery's bands: %+v", p)
	}
	if side, ok := cleanSide(p.Likes); !ok || len(side.Refs) != 3 {
		t.Fatalf("a converted side should still save: %+v %v", side, ok)
	}
}

// Always marks only a liked word or tag, and Complete adds each one a prompt doesn't name.
func TestAlwaysWordsCompleteAPrompt(t *testing.T) {
	t.Parallel()
	var p Preferences
	likes := taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "film grain", Always: true}, {Kind: "models", ID: "alpha", Always: true}, {Kind: "words", ID: "dunes", Never: true}}}
	dislikes := taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon", Always: true, Never: true}}}
	if !(PreferenceEdit{Likes: &likes, Dislikes: &dislikes}).apply(&p) {
		t.Fatal("the edit was refused")
	}
	want := []taste.Ref{{Kind: "words", ID: "film grain", Always: true}, {Kind: "models", ID: "alpha"}, {Kind: "words", ID: "dunes"}}
	if !slices.Equal(p.Likes.Refs, want) || !slices.Equal(p.Dislikes.Refs, []taste.Ref{{Kind: "words", ID: "neon", Never: true}}) {
		t.Fatalf("marks kept: likes %+v, dislikes %+v", p.Likes.Refs, p.Dislikes.Refs)
	}
	always, _ := p.Likes.Split()
	s := taste.Steering{Always: always}
	for prompt, want := range map[string]string{"a quiet street.": "a quiet street, film grain", "dunes with film grain": "dunes with film grain", "": "",
		"A street.\n\noverall_soundscape: Rain.\nnon_diegetic_music: N/A": "A street, film grain\n\noverall_soundscape: Rain.\nnon_diegetic_music: N/A",
		"A street.\nnon_diegetic_music: N/A":                              "A street, film grain\nnon_diegetic_music: N/A"} {
		if got := s.Complete(prompt); got != want {
			t.Errorf("Complete(%q) = %q, want %q", prompt, got, want)
		}
		if lacking := s.Lacking(prompt); prompt != "" && strings.Contains(lacking, `"film grain"`) != (prompt != want) {
			t.Errorf("Lacking(%q) = %q", prompt, lacking)
		}
	}
}

func TestReferencesAreKnownAndExclusive(t *testing.T) {
	t.Parallel()
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "resolutions", ID: "1k"}}}); ok {
		t.Error("a resolution that is no band was kept")
	}
	side, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "no-loras"}, {Kind: "traits", ID: "cloud"}, {Kind: "traits", ID: "loras"}}})
	if !ok || fmt.Sprint(side.Refs) != "[{traits cloud false false} {traits loras false false}]" {
		t.Errorf("liking With LoRAs should take Without LoRAs off: %v %v", side.Refs, ok)
	}
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "upscaled"}}}); ok {
		t.Error("an unknown trait was kept")
	}
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "roles", ID: "painter"}}}); ok {
		t.Error("a role the Library has none of was kept")
	}
}

// An old cast waits in the profile for Dream's migration, whatever is edited while Dream is off.
func TestAnOldCastOutlivesEdits(t *testing.T) {
	t.Parallel()
	s, a := tastetest.New(t)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO taste_profiles VALUES (?,'{"cast":["an old diver"],"areas":["dream"]}')`, a.ID)
		return err
	})
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := Edit(t.Context(), tx, a.ID, PreferenceEdit{Areas: &[]string{"writing"}})
		return err
	})
	var cast, areas string
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT value->'$.cast',value->'$.areas' FROM taste_profiles WHERE account_id=?", a.ID).Scan(&cast, &areas)
	}); err != nil || cast != `["an old diver"]` || areas != `["writing"]` {
		t.Fatalf("cast %s, areas %s: %v", cast, areas, err)
	}
}
