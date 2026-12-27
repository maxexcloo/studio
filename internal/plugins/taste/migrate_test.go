package taste

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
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
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", testsqlite.MigrationsBefore(t, sub, "007")); err != nil {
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

// migrated is a profile stored before a migration, as every migration leaves it.
func migrated(t *testing.T, before, profile string) Preferences {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", testsqlite.MigrationsBefore(t, sub, before)); err != nil {
		t.Fatal(err)
	}
	a, err := db.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?, ?)`, a.ID, profile)
		return err
	}); err != nil {
		t.Fatal(err)
	}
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

// Everyone in a cast becomes a saved character, once each and in order, joining one already saved.
func TestCastBecomesSavedCharacters(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", testsqlite.MigrationsBefore(t, sub, "144")); err != nil {
		t.Fatal(err)
	}
	var accounts []store.Account
	for _, name := range []string{"person", "other", "none"} {
		a, err := db.Account(ctx, name, name)
		if err != nil {
			t.Fatal(err)
		}
		accounts = append(accounts, a)
	}
	a, other, none := accounts[0], accounts[1], accounts[2]
	long := strings.TrimSpace(strings.Repeat("a calm potter with clay on both hands, ", 8))
	saved := map[string]int64{}
	for name, appearance := range map[string]string{"Mara": "A tall sailor\nwith  a grey braid", "Ines": long, "Old diver": "someone else", "Old diver 5": "someone else again"} {
		c, err := db.SaveCharacter(ctx, a.ID, store.Character{Name: name, Appearance: appearance})
		if err != nil {
			t.Fatal(err)
		}
		saved[name] = c.ID
	}
	cast, _ := json.Marshal([]string{"a woman in her forties with a grey bob and round glasses", "a tall sailor with a grey braid",
		store.Character{Appearance: long}.Sketch(), "a woman in her forties with a grey bob, laughing", "an old diver"})
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for id, value := range map[int64]string{a.ID: `{"likes":{"text":"Calm","refs":[]},"dislikes":{"text":"","refs":[]},"areas":["dream"],"cast":` + string(cast) + `}`,
			other.ID: `{"areas":["dream"],"cast":["an old diver"]}`, none.ID: `{"areas":["dream"]}`} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?, ?)`, id, value); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "taste", sub); err != nil {
		t.Fatal(err)
	}
	read := func(account int64) (p Preferences, lines []string) {
		t.Helper()
		characters, err := db.Characters(ctx, account)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) { p, err = readPreferences(ctx, tx, account); return err }); err != nil {
			t.Fatal(err)
		}
		for _, id := range p.Characters {
			i := slices.IndexFunc(characters, func(c store.Character) bool { return c.ID == id })
			lines = append(lines, characters[i].Name+": "+characters[i].Sketch())
		}
		return p, lines
	}
	p, lines := read(a.ID)
	if want := []string{"Woman in her forties with a grey bob and: a woman in her forties with a grey bob and round glasses", "Mara: A tall sailor with a grey braid",
		"Ines: " + store.Character{Appearance: long}.Sketch(), "Woman in her forties with a grey bob: a woman in her forties with a grey bob, laughing"}; len(lines) != 5 || !slices.Equal(lines[:4], want) {
		t.Fatalf("the cast became %q, want %q", lines, want)
	}
	// Its name and its number are both taken, so it keeps one of its own.
	if !strings.HasPrefix(lines[4], "Old diver ") || !strings.HasSuffix(lines[4], ": an old diver") {
		t.Errorf("a taken name lost someone: %q", lines[4])
	}
	if p.Likes.Text != "Calm" || p.Characters[1] != saved["Mara"] || p.Characters[2] != saved["Ines"] {
		t.Errorf("the profile or its saved characters changed: %+v", p)
	}
	if _, lines := read(other.ID); !slices.Equal(lines, []string{"Old diver: an old diver"}) {
		t.Errorf("another account's cast became %q", lines)
	}
	if p, _ := read(none.ID); len(p.Characters) != 0 {
		t.Errorf("a profile without a cast gained %v", p.Characters)
	}
}

func TestOrientationSquaresWithinATenth(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		width, height float64
		want          string
	}{{1024, 1024, "square"}, {1100, 1000, "square"}, {900, 1000, "square"}, {1120, 1000, "landscape"}, {1344, 768, "landscape"},
		{880, 1000, "portrait"}, {832, 1248, "portrait"}, {0, 768, ""}} {
		if got := taste.Orientation(c.width, c.height); got != c.want {
			t.Errorf("Orientation(%v, %v) = %q, want %q", c.width, c.height, got, c.want)
		}
	}
}

// A resolution holds what the gallery's Size filter lists under it: sizes by their long edge.
func TestResolutionIsTheGalleryBandOfTheLongEdge(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		width, height float64
		want          string
	}{{1024, 1024, "up-to-1k"}, {640, 640, "up-to-1k"}, {832, 480, "up-to-1k"}, {1344, 768, "1k-1.5k"}, {768, 1344, "1k-1.5k"},
		{1280, 720, "1k-1.5k"}, {1536, 1536, "1k-1.5k"}, {1920, 1080, "1.5k-2k"}, {2048, 2048, "1.5k-2k"}, {4096, 2304, "over-2k"}, {0, 1024, ""}} {
		if got := taste.Resolution(c.width, c.height); got != c.want {
			t.Errorf("Resolution(%v, %v) = %q, want %q", c.width, c.height, got, c.want)
		}
	}
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "resolutions", ID: "1k"}}}); ok {
		t.Error("a resolution that is no band was kept")
	}
	// A liked range steers every sample whose long edge it holds, image or clip.
	samples := []sample{{resolution: taste.Resolution(1344, 768), weight: 1}, {resolution: taste.Resolution(1280, 720), weight: 1}, {resolution: taste.Resolution(1024, 1024), weight: 1}}
	p := defaultPreferences()
	p.Likes.Refs = []taste.Ref{{Kind: "resolutions", ID: "1k-1.5k"}}
	steer(samples, p, taste.Facts{})
	if samples[0].weight != 2 || samples[1].weight != 2 || samples[2].weight != 1 {
		t.Errorf("a liked range didn't steer the samples within it: %+v", samples)
	}
	if lines := strings.Join((taste.Steering{Likes: p.Likes}).Lines(), "\n"); !strings.Contains(lines, "Favorite resolutions: 1K–1.5K") {
		t.Errorf("writers should read a range by the gallery's name: %s", lines)
	}
}

func TestTraitsAreDetectedAndExclusive(t *testing.T) {
	t.Parallel()
	if got := (taste.Facts{}).ResultTraits("grok-imagine-image", nil); !slices.Equal(got, []string{"no-loras", "cloud", "censored"}) {
		t.Errorf("a cloud result without LoRAs read as %v", got)
	}
	if got := (taste.Facts{}).ResultTraits("flux", []string{"ink"}); !slices.Equal(got, []string{"loras", "local"}) {
		t.Errorf("a local result with LoRAs read as %v", got)
	}
	side, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "no-loras"}, {Kind: "traits", ID: "cloud"}, {Kind: "traits", ID: "loras"}}})
	if !ok || fmt.Sprint(side.Refs) != "[{traits cloud false false} {traits loras false false}]" {
		t.Errorf("liking With LoRAs should take Without LoRAs off: %v %v", side.Refs, ok)
	}
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "upscaled"}}}); ok {
		t.Error("an unknown trait was kept")
	}
	s := taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "local"}}}, Never: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "no-loras", Never: true}}}}
	if s.TraitLean("cloud") >= 1 || s.TraitLean("local") <= 1 || s.TraitLean("no-loras") != 0 || s.TraitLean("loras") <= 1 {
		t.Errorf("trait leanings wrong: cloud %v local %v no-loras %v loras %v", s.TraitLean("cloud"), s.TraitLean("local"), s.TraitLean("no-loras"), s.TraitLean("loras"))
	}
	// A liked trait steers the samples that have it.
	samples := []sample{{model: "flux", loras: []string{"ink"}, weight: 1}, {model: "flux", weight: 1}}
	p := defaultPreferences()
	p.Likes.Refs = []taste.Ref{{Kind: "traits", ID: "loras"}}
	steer(samples, p, taste.Facts{})
	if samples[0].weight != 2 || samples[1].weight != 1 {
		t.Errorf("a liked trait didn't steer its samples: %+v", samples)
	}
}

// Families, roles and a model's own traits match through what Radiance's cards and the Library say.
func TestFamiliesRolesAndModelTraitsMatch(t *testing.T) {
	t.Parallel()
	facts := taste.Facts{Families: map[string]string{"flux-dev": "flux", "qwen-image": "qwen"},
		ModelTraits: map[string][]string{"flux-dev": {"uncensored", "slow"}, "qwen-image": {"censored", "fast"}},
		Role:        func(name string) string { return string(library.RoleOf(name)) }}
	steered := func(likes []taste.Ref, dislikes ...taste.Ref) []float64 {
		samples := []sample{{model: "flux-dev", loras: []string{"anime style"}, weight: 1}, {model: "qwen-image", loras: []string{"heron"}, weight: 1},
			{model: "grok-imagine-image", weight: 1}}
		p := defaultPreferences()
		p.Likes.Refs, p.Dislikes.Refs = likes, dislikes
		steer(samples, p, facts)
		return []float64{samples[0].weight, samples[1].weight, samples[2].weight}
	}
	for _, c := range []struct {
		name     string
		likes    []taste.Ref
		dislikes []taste.Ref
		want     []float64
	}{
		{"a liked family", []taste.Ref{{Kind: "families", ID: "flux"}}, nil, []float64{2, 1, 1}},
		{"the cloud models' family", []taste.Ref{{Kind: "families", ID: "grok-imagine"}}, nil, []float64{1, 1, 2}},
		{"a family never wanted", nil, []taste.Ref{{Kind: "families", ID: "qwen", Never: true}}, []float64{1, 0, 1}},
		{"a liked role", []taste.Ref{{Kind: "roles", ID: "style"}}, nil, []float64{2, 1, 1}},
		{"a disliked role", nil, []taste.Ref{{Kind: "roles", ID: "concept"}}, []float64{1, .25, 1}},
		{"liked uncensored models", []taste.Ref{{Kind: "traits", ID: "uncensored"}}, nil, []float64{2, 1, 1}},
		{"censored models never wanted", nil, []taste.Ref{{Kind: "traits", ID: "censored", Never: true}}, []float64{1, 0, 0}},
		{"liked fast models", []taste.Ref{{Kind: "traits", ID: "fast"}}, nil, []float64{1, 2, 1}},
		{"disliked slow models", nil, []taste.Ref{{Kind: "traits", ID: "slow"}}, []float64{.25, 1, 1}},
	} {
		if got := steered(c.likes, c.dislikes...); !slices.Equal(got, c.want) {
			t.Errorf("%s weighed the samples %v, want %v", c.name, got, c.want)
		}
	}

	// Dream leans to a model or LoRA by the same references.
	s := taste.Steering{On: true, Likes: taste.Side{Refs: []taste.Ref{{Kind: "families", ID: "flux"}, {Kind: "traits", ID: "fast"}, {Kind: "roles", ID: "style"}}},
		Never: taste.Side{Refs: []taste.Ref{{Kind: "roles", ID: "pose", Never: true}}}}
	if flux, qwen := s.ModelLean(facts, "flux-dev"), s.ModelLean(facts, "qwen-image"); flux != 1 || qwen != 2 {
		t.Errorf("a liked family on a slow model should lean 2 × ½ and a fast model 2: flux %v qwen %v", flux, qwen)
	}
	if style, pose, plain := s.LoRALean(facts, "anime style"), s.LoRALean(facts, "kneeling pose"), s.LoRALean(facts, "heron"); style != 2 || pose != 0 || plain != 1 {
		t.Errorf("LoRAs should lean by their roles: style %v pose %v concept %v", style, pose, plain)
	}
	never := taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "traits", ID: "uncensored", Never: true}}}}
	if never.ModelLean(facts, "flux-dev") != 0 || never.ModelLean(facts, "qwen-image") == 0 {
		t.Error("uncensored models never wanted should rule out only them")
	}
	if _, ok := cleanSide(taste.Side{Refs: []taste.Ref{{Kind: "roles", ID: "painter"}}}); ok {
		t.Error("a role the Library has none of was kept")
	}
	lines := strings.Join(s.Lines(), "\n")
	for _, want := range []string{"Favorite model families: flux", "Favorite LoRA roles: style", "Prefer results: From fast models", "Never use these LoRA roles: pose"} {
		if !strings.Contains(lines, want) {
			t.Errorf("writers lost %q:\n%s", want, lines)
		}
	}
}
