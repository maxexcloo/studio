package taste

import (
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

// The old profile's writers received, per area, these lines; after the move to Likes, Dislikes and
// never-marked Dislikes each area still on receives the same information, and an area off still
// receives only what must never appear.
func TestLikesAndDislikesKeepWhatWritersReceived(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	before := fstest.MapFS{}
	names, _ := fs.Glob(schema, "migrations/*.sql")
	for _, name := range names {
		if name < "migrations/007" {
			body, _ := fs.ReadFile(schema, name)
			before[filepath.Base(name)] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "taste", before); err != nil {
		t.Fatal(err)
	}
	a, err := db.Account(ctx, "person", "Person")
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
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", sub); err != nil {
		t.Fatal(err)
	}

	shared := []string{"More of: lantern, red dress", "Favorite models: alpha", "Favorite LoRAs: ink",
		"Favorite shapes: Portrait", "Less of: clutter", "Use these models less: beta",
		"Use these shapes less: Landscape", "Never include these or anything equivalent, not even negated: Clown, neon"}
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
		steering, err := SteeringFor(ctx, db, a.ID, c.area)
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
	p, err := SteeringFor(ctx, db, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(p.Phrases(), []string{"Clown", "neon"}) || len(p.Likes.Refs) != 5 || len(p.Dislikes.Refs) != 3 || p.Shapes["portrait"] != 1 {
		t.Fatalf("picks or exclusions not kept: %+v", p)
	}
}

// Stored ratio shapes become their orientations, merged, a shape both liked and disliked staying liked.
func TestShapesBecomeOrientations(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	before := fstest.MapFS{}
	names, _ := fs.Glob(schema, "migrations/*.sql")
	for _, name := range names {
		if name < "migrations/016" {
			body, _ := fs.ReadFile(schema, name)
			before[filepath.Base(name)] = &fstest.MapFile{Data: body}
		}
	}
	if err := db.MigratePlugin(ctx, "taste", before); err != nil {
		t.Fatal(err)
	}
	a, err := db.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?, ?)`, a.ID, `{"likes":{"text":"Calm","refs":[
			{"kind":"shapes","id":"0.67"},{"kind":"words","id":"lantern"},{"kind":"shapes","id":"0.8"},{"kind":"shapes","id":"1.05"}]},
			"dislikes":{"text":"","refs":[{"kind":"shapes","id":"1.78"},{"kind":"shapes","id":"1.5","never":true},{"kind":"shapes","id":"0.56"},{"kind":"models","id":"beta"}]},
			"areas":["dream"]}`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", sub); err != nil {
		t.Fatal(err)
	}
	var p Preferences
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = readPreferences(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(p.Likes.Refs) != "[{shapes portrait false} {words lantern false} {shapes square false}]" ||
		fmt.Sprint(p.Dislikes.Refs) != "[{shapes landscape true} {models beta false}]" || p.Likes.Text != "Calm" || fmt.Sprint(p.Areas) != "[dream]" {
		t.Fatalf("shapes not converted to orientations: %+v", p)
	}
}

func TestOrientationSquaresWithinATenth(t *testing.T) {
	for _, c := range []struct {
		width, height float64
		want          string
	}{{1024, 1024, "square"}, {1100, 1000, "square"}, {900, 1000, "square"}, {1120, 1000, "landscape"}, {1344, 768, "landscape"},
		{880, 1000, "portrait"}, {832, 1248, "portrait"}, {0, 768, ""}} {
		if got := Orientation(c.width, c.height); got != c.want {
			t.Errorf("Orientation(%v, %v) = %q, want %q", c.width, c.height, got, c.want)
		}
	}
}

func TestResolutionIsTheNearestTier(t *testing.T) {
	for _, c := range []struct {
		kind          string
		width, height float64
		want          string
	}{{"image", 1024, 1024, "1k"}, {"image", 1344, 768, "1k"}, {"image", 1536, 1536, "1.5k"}, {"image", 2048, 2048, "2k"},
		{"image", 4096, 4096, "2k"}, {"image", 640, 640, "0.5k"}, {"video", 1280, 720, "720p"}, {"video", 832, 480, "480p"},
		{"video", 1920, 1080, "1080p"}, {"audio", 1024, 1024, ""}, {"image", 0, 1024, ""}} {
		if got := Resolution(c.kind, c.width, c.height); got != c.want {
			t.Errorf("Resolution(%s, %v, %v) = %q, want %q", c.kind, c.width, c.height, got, c.want)
		}
	}
}

func TestTraitsAreDetectedAndExclusive(t *testing.T) {
	if got := Traits("cloud/grok-imagine-image", nil); !slices.Equal(got, []string{"no-loras", "cloud"}) {
		t.Errorf("a cloud result without LoRAs read as %v", got)
	}
	if got := Traits("flux", []string{"ink"}); !slices.Equal(got, []string{"loras", "local"}) {
		t.Errorf("a local result with LoRAs read as %v", got)
	}
	side, ok := cleanSide(Side{Refs: []Ref{{Kind: "traits", ID: "no-loras"}, {Kind: "traits", ID: "cloud"}, {Kind: "traits", ID: "loras"}}})
	if !ok || fmt.Sprint(side.Refs) != "[{traits cloud false} {traits loras false}]" {
		t.Errorf("liking With LoRAs should take Without LoRAs off: %v %v", side.Refs, ok)
	}
	if _, ok := cleanSide(Side{Refs: []Ref{{Kind: "traits", ID: "upscaled"}}}); ok {
		t.Error("an unknown trait was kept")
	}
	s := Steering{On: true, Likes: Side{Refs: []Ref{{Kind: "traits", ID: "local"}}}, Never: Side{Refs: []Ref{{Kind: "traits", ID: "no-loras", Never: true}}}}
	if s.TraitLean("cloud") >= 1 || s.TraitLean("local") <= 1 || s.TraitLean("no-loras") != 0 || s.TraitLean("loras") <= 1 {
		t.Errorf("trait leanings wrong: cloud %v local %v no-loras %v loras %v", s.TraitLean("cloud"), s.TraitLean("local"), s.TraitLean("no-loras"), s.TraitLean("loras"))
	}
	// A liked trait steers the samples that have it.
	samples := []sample{{model: "flux", loras: []string{"ink"}, weight: 1}, {model: "flux", weight: 1}}
	p := defaultPreferences()
	p.Likes.Refs = []Ref{{Kind: "traits", ID: "loras"}}
	steer(samples, p)
	if samples[0].weight != 2 || samples[1].weight != 1 {
		t.Errorf("a liked trait didn't steer its samples: %+v", samples)
	}
}
