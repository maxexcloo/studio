package templates

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/migrations"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// migrate readies a store's templates as Studio does whenever it starts.
func migrate(ctx context.Context, db *store.Store) error {
	if err := db.MigratePlugin(ctx, "library", migrations.Files); err != nil {
		return err
	}
	return Seed(ctx, db)
}

func templateStore(t *testing.T) *store.Store {
	t.Helper()
	db, err := testsqlite.OpenAt(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	return db
}

var shotWords = regexp.MustCompile(`(?i)\b(?:cuts?|(?:multiple|several|two|three) shots|one take|unbroken|continuous (?:shot|take))\b`)

func TestBuiltInsSitInAtMostFiveFolders(t *testing.T) {
	t.Parallel()
	menus := map[string]map[TemplateGroup]bool{"animate": {}, "edit": {}, "recreate": {}}
	seen := map[string]bool{}
	for _, s := range systemTemplates {
		if seen[s.ID] {
			t.Errorf("two built-ins are %s", s.ID)
		}
		seen[s.ID] = true
		if s.Uncensored {
			t.Errorf("%s: no built-in is uncensored", s.ID)
		}
		if strings.Contains(s.Instruction+s.Video, `"`) {
			t.Errorf("%s quotes words a writer could copy", s.ID)
		}
		if s.Kind == "improve" || s.Modifier {
			if s.Opposes != "" && !slices.ContainsFunc(systemTemplates, func(o Template) bool { return o.ID == s.Opposes && o.Opposes == s.ID }) {
				t.Errorf("%s opposes %s, which doesn't oppose it back", s.ID, s.Opposes)
			}
			continue
		}
		if !slices.Contains(folders[s.Kind], s.Group) && !s.Open {
			t.Errorf("%s has no folder of its kind: %q", s.ID, s.Group)
		}
		if s.Open {
			// It lists above the folders, so it makes none.
			if s.Kind == "animate" && s.Video == "" {
				t.Errorf("%s has no direction for a run without the assistant", s.ID)
			}
			continue
		}
		if s.Kind == "animate" {
			menus["animate"][s.Group] = true
			if s.Video == "" {
				t.Errorf("%s has no direction for a run without the assistant", s.ID)
			}
			// Only a modifier or the person asks for cuts.
			if shotWords.MatchString(s.Instruction) {
				t.Errorf("%s settles how many shots the clip has", s.ID)
			}
			continue
		}
		for _, action := range []string{"edit", "recreate"} {
			if s.Allows(action) {
				menus[action][s.Group] = true
			}
		}
	}
	for menu, groups := range menus {
		if len(groups) > 5 {
			t.Errorf("%s shows %d built-in folders", menu, len(groups))
		}
	}
}

func TestDirectionAdaptsOnlyDynamicTemplates(t *testing.T) {
	t.Parallel()
	fixed := Template{Instruction: "Light it from one window."}
	if text := fixed.Direction(); text != fixed.Instruction {
		t.Fatalf("a fixed template should go as written: %q", text)
	}
	dynamic := fixed
	dynamic.Dynamic = true
	if text := dynamic.Direction(); !strings.HasPrefix(text, fixed.Instruction) || text == fixed.Instruction {
		t.Fatalf("a dynamic template should be a direction to adapt: %q", text)
	}
}

// Every change template's direction opens with whose picture it is, once, and an animation's, which may
// bring people in, never does.
func TestOnlyChangeTemplatesLeadWithTheSubject(t *testing.T) {
	t.Parallel()
	db := templateStore(t)
	lead := target.Direction(target.Template{Change: true})
	for _, kind := range []string{"animate", "change"} {
		list, err := List(t.Context(), db, accounts.Account{}, kind)
		if err != nil || len(list) == 0 {
			t.Fatalf("%d %s templates: %v", len(list), kind, err)
		}
		for _, template := range list {
			text := template.Direction()
			want := 0
			if kind == "change" {
				want = 1
			}
			if strings.Count(text, lead) != want || want == 1 && !strings.HasPrefix(text, lead+template.Instruction) {
				t.Errorf("%s has the wrong lead:\n%s", template.ID, text)
			}
			// Dream shows its writer 2,000 characters, after a shape of up to 170.
			if kind == "change" && !template.Pick && len(text) > 1800 {
				t.Errorf("%s is %d characters, more than Dream's writer is shown", template.ID, len(text))
			}
		}
	}
}

// Pick for Me offers every template of its folder that the action takes, none always first, and what is chosen is
// that very template, which then runs as though it had been picked.
func TestPickForMeOffersItsWholeFolder(t *testing.T) {
	t.Parallel()
	db := templateStore(t)
	named := regexp.MustCompile(`(?m)^- ([^:]+): `)
	picks := 0
	for _, kind := range []string{"animate", "change"} {
		list, err := List(t.Context(), db, accounts.Account{}, kind)
		if err != nil {
			t.Fatal(err)
		}
		for _, pick := range list {
			if !pick.Pick {
				continue
			}
			picks++
			// What a picture already shows always suits it, so a change says to choose something else. A clip may
			// well go on with what its picture shows.
			if choice, err := pick.Choice(t.Context(), db, accounts.Account{}, "", rand.New(rand.NewPCG(1, 0))); err != nil || choice.Change != (kind == "change") {
				t.Errorf("%s chooses a change: %v, %v", pick.ID, choice.Change, err)
			}
			actions := []string{"edit", "recreate"}
			if kind == "animate" {
				actions = []string{""}
			}
			for _, action := range actions {
				if action != "" && !pick.Allows(action) {
					continue
				}
				want, first := map[string]Template{}, map[string]bool{}
				for _, other := range list {
					if other.Group == pick.Group && other.Dynamic && !other.Pick && !other.Modifier && !other.Uncensored && (action == "" || other.Allows(action)) {
						want[other.Name] = other
					}
				}
				for seed := range uint64(100) {
					choice, err := pick.Choice(t.Context(), db, accounts.Account{}, action, rand.New(rand.NewPCG(seed, 0)))
					if err != nil {
						t.Fatal(err)
					}
					var chose string
					got, err := choice.Make(t.Context(), "A quiet pier", nil, func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
						found := named.FindAllStringSubmatch(messages[0].Content, -1)
						if len(found) != len(want) || strings.Contains(messages[0].Content, want[found[0][1]].Instruction) {
							t.Fatalf("%s %s offered %q, want %d by name and description", pick.ID, action, found, len(want))
						}
						first[found[0][1]], chose = true, found[int(seed)%len(found)][1]
						return `{"choice":"` + strings.ToUpper(chose) + `: and why"}`, nil
					})
					if err != nil || !reflect.DeepEqual(got, want[chose]) || got.Direction() != want[chose].Direction() || got.Pick {
						t.Fatalf("%s %s chose %q and got %+v, %v", pick.ID, action, chose, got, err)
					}
				}
				if len(first) != len(want) {
					t.Errorf("%s %s led with %v, want each of %d in turn", pick.ID, action, first, len(want))
				}
			}
		}
	}
	if picks != 8 {
		t.Errorf("found %d Pick for Me templates", picks)
	}
	// A name that isn't there is asked for once more, then fails rather than standing for another.
	asks := 0
	_, err := Choice{Asks: "Choose.", Among: []Template{{Name: "One"}, {Name: "Two"}}}.Make(t.Context(), "", nil, func(context.Context, []radiance.ChatMessage) (string, error) {
		asks++
		return `{"choice":"Three"}`, nil
	})
	if !errors.Is(err, asking.ErrUnusable) || asks != 2 {
		t.Errorf("a name not offered gave %v after %d asks", err, asks)
	}
}

// A clip's modifier is chosen like a template, and None stands among them as one more, first as often as any.
func TestNoModifierIsAsEasyToChooseAsOne(t *testing.T) {
	t.Parallel()
	if Modifying(nil, rand.New(rand.NewPCG(1, 0))).Open() {
		t.Error("without modifiers there is nothing to choose")
	}
	music := Template{Name: "Music", Description: "Adds a score.", Instruction: "Add music."}
	first := map[string]int{}
	for seed := range uint64(100) {
		choice := Modifying([]Template{music}, rand.New(rand.NewPCG(seed, 0)))
		first[choice.Among[0].Name]++
		for name, want := range map[string]string{"None": "", "Music": music.Instruction} {
			asked := false
			got, err := choice.Make(t.Context(), "A quiet pier", nil, func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
				asked = strings.Contains(messages[0].Content, "- None: ") && strings.Contains(messages[0].Content, "- Music: Adds a score.")
				return `{"choice":"` + name + `"}`, nil
			})
			if err != nil || !asked || got.Name != name || got.Instruction != want {
				t.Fatalf("choosing %s gave %+v, %v", name, got, err)
			}
		}
	}
	if first["None"] < 30 || first["Music"] < 30 {
		t.Errorf("one leads the other: %v", first)
	}
}

func TestEachModifierChangesTheWrittenInstruction(t *testing.T) {
	t.Parallel()
	theme, err := Find(t.Context(), nil, accounts.Account{}, "animate", "animate:mishap")
	if err != nil {
		t.Fatal(err)
	}
	brief := func(modifiers ...Template) string {
		b := motion.Brief{Model: "MiniMax H3", Prompting: models.Prompting{Format: h3.Sections, Cuts: true}, Audio: true, Seconds: 8, Theme: theme.Instruction, Opening: &items.Media{Kind: "image", Caption: "a cook at a stove"}}
		b.Settle(theme.Decides())
		for _, m := range modifiers {
			b.Modifiers = append(b.Modifiers, m.Instruction)
			b.Settle(m.Decides())
		}
		return b.Instruction()
	}
	plain := brief()
	for _, m := range systemTemplates {
		if m.Kind == "animate" && m.Modifier {
			if text := brief(m); text == plain || !strings.Contains(text, m.Instruction) {
				t.Errorf("%s changes nothing", m.ID)
			}
		}
	}
	cuts, err := Find(t.Context(), nil, accounts.Account{}, "animate", "animate:quick-cuts")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(plain, "where cuts are asked for") {
		t.Errorf("only what is asked for should cut a clip:\n%s", plain)
	}
	if cuts.Suits(capability.Set{Kind: "video", Audio: true}) || !cuts.Suits(capability.Set{Kind: "video", Cuts: true}) {
		t.Error("Quick Cuts needs a model that can cut")
	}
}

func TestShapeIsForScreensOnly(t *testing.T) {
	t.Parallel()
	db := templateStore(t)
	selfie, err := Find(t.Context(), db, accounts.Account{}, "change", "change:mirror-selfie")
	if err != nil {
		t.Fatal(err)
	}
	caps := capability.Set{Kind: "image"}
	if s, _ := selfie.Shape(caps, provenance.ProviderCloud); s.Aspect != "9:16" || s.Size != "" {
		t.Fatalf("a cloud model takes the aspect: %+v", s)
	}
	if s, words := (Template{}).Shape(caps, provenance.ProviderCloud); s.Aspect != "" || s.Size != "" || words != "" {
		t.Fatalf("any other template keeps the picture's shape: %+v %q", s, words)
	}
	if s, words := selfie.Shape(capability.Set{Kind: "video"}, provenance.ProviderRadiance); s.Size != "" || words != "" {
		t.Fatalf("a clip keeps its shape: %+v %q", s, words)
	}
	ways := map[string]string{"9:16": "a vertical 9:16 picture", "16:9": "a horizontal 16:9 picture"}
	for _, s := range systemTemplates {
		if s.Aspect == "" {
			continue
		}
		for _, provider := range []provenance.Provider{provenance.ProviderCloud, provenance.ProviderRadiance} {
			if _, words := s.Shape(caps, provider); ways[s.Aspect] == "" || !strings.Contains(words, ways[s.Aspect]) {
				t.Errorf("%s doesn't tell its writer the shape it sets: %q", s.ID, words)
			}
		}
	}
}

func TestFolderMigrationKeepsUneditedBuiltInsUnedited(t *testing.T) {
	ctx := t.Context()
	db := templateStore(t)
	move, err := migrations.Files.ReadFile("148_template_folders.sql")
	if err != nil {
		t.Fatal(err)
	}
	put := func(tx *sql.Tx, id, data string, uncensored int) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'styles',?,?,'',?,?,1)`, id, id, data, uncensored); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		// As an older Studio left them: a built-in, a place and a retired one, records and seeds alike.
		for id, group := range map[string]string{"change:relight": "Lighting & Weather", "change:waters-edge": "Outfit & Setting", "animate:dialogue": "Acting"} {
			if _, err := tx.ExecContext(ctx, "UPDATE library_items SET data=json_set(data,'$.group',?) WHERE id=?", group, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE library_style_seeds SET entry=json_set(entry,'$.data.group',?) WHERE id=?", group, id); err != nil {
				return err
			}
		}
		retired := `{"kind":"change","instruction":"Old.","group":"Surprise"}`
		put(tx, "change:retired", retired, 0)
		if _, err := tx.ExecContext(ctx, `INSERT INTO library_style_seeds VALUES ('change:retired', json_object('kind','styles','id','change:retired','name','change:retired','description','','data',json(?)))`, retired); err != nil {
			return err
		}
		put(tx, "own-loose", `{"kind":"animate","instruction":"Sway."}`, 0)
		put(tx, "own-outfit", `{"kind":"change","instruction":"A red hat.","group":"Outfit & Setting"}`, 0)
		put(tx, "own-modifier", `{"kind":"animate","instruction":"Briskly.","modifier":true}`, 0)
		put(tx, "own-marked", `{"kind":"change","instruction":"A neutral test."}`, 1)
		_, err := tx.ExecContext(ctx, string(move))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	group := func(id string) string {
		e, err := records.Get(ctx, db, 0, "styles", id)
		if err != nil {
			t.Fatal(err)
		}
		var data struct{ Group string }
		if err := json.Unmarshal(e.Data, &data); err != nil {
			t.Fatal(err)
		}
		return data.Group
	}
	for id, want := range map[string]TemplateGroup{"change:relight": GroupScene, "change:waters-edge": GroupScene, "animate:dialogue": GroupPeople, "change:retired": GroupOutfit,
		"own-loose": GroupAction, "own-outfit": GroupOutfit, "own-modifier": "", "own-marked": ""} {
		if got := group(id); got != string(want) {
			t.Errorf("%s moved to %q, want %q", id, got, want)
		}
	}
	// Unedited built-ins still follow their seeds, so the retired one goes and the rest aren't edited.
	if err := Seed(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err := records.Get(ctx, db, 0, "styles", "change:retired"); err == nil {
		t.Error("an unedited retired built-in stayed")
	}
	for _, s := range systemTemplates {
		e, err := records.Get(ctx, db, 0, "styles", s.ID)
		if err != nil || !sameWording(e, builtInEntry(s)) {
			t.Errorf("%s reads as edited after the migration: %v", s.ID, err)
		}
	}
}

// Best Fit and Surprise Me lead both kinds in no folder, find their idea in the picture alone, and
// reach a Studio that seeded its templates before they existed.
func TestBestFitAndSurpriseMeLeadTheirMenus(t *testing.T) {
	t.Parallel()
	db := templateStore(t)
	ids := []string{"animate:best-fit", "animate:surprise-me", "change:best-fit", "change:surprise-me"}
	mine := records.Entry{Kind: "styles", ID: ids[0], Name: "Mine", Data: json.RawMessage(`{"kind":"animate","group":"Camera","instruction":"My own words."}`)}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		for _, id := range ids {
			for _, query := range []string{"DELETE FROM library_items WHERE kind='styles' AND id=?", "DELETE FROM library_item_versions WHERE kind='styles' AND id=?", "DELETE FROM library_style_seeds WHERE id=?"} {
				if _, err := tx.Exec(query, id); err != nil {
					return err
				}
			}
		}
		// Someone's own record already under the ID stays theirs.
		_, err := records.Save(t.Context(), tx, mine, 0)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Seed(t.Context(), db); err != nil {
			t.Fatal(err)
		}
	}
	if own, err := Find(t.Context(), db, accounts.Account{}, "animate", ids[0]); err != nil || own.Name != "Mine" || own.Instruction != "My own words." {
		t.Fatalf("seeding replaced someone's own record: %+v %v", own, err)
	}
	for _, id := range ids[1:] {
		kind, name, _ := strings.Cut(id, ":")
		got, err := Find(t.Context(), db, accounts.Account{}, kind, id)
		if err != nil {
			t.Fatal(err)
		}
		if got.Group != "" || !got.Dynamic || got.Pick || !got.Open || got.Fresh != (name == "surprise-me") || got.Unreviewed || !got.Allows("edit") || !got.Allows("recreate") {
			t.Errorf("%s isn't a reviewed dynamic template above the folders: %+v", id, got)
		}
		if words := strings.Fields(got.Description); len(words) < 2 || len(words) > 5 || len([]rune(got.Description)) > 32 || !strings.HasSuffix(got.Description, ".") {
			t.Errorf("%s has an unfit description: %q", id, got.Description)
		}
		if text := got.Direction(); !strings.HasSuffix(text, got.Instruction) || strings.Contains(text, "\n- ") {
			t.Errorf("%s should direct in its own words alone: %q", id, text)
		}
	}
	// An administrator may switch one off, but nothing else goes without a folder.
	record, err := records.Get(t.Context(), db, 0, "styles", "animate:surprise-me")
	if err != nil {
		t.Fatal(err)
	}
	record.ID = "animate:mine"
	if err := Valid(&record); err != nil {
		t.Errorf("a person's own open template needs no folder: %v", err)
	}
	if err := records.SetData(&record, "open", false); err != nil {
		t.Fatal(err)
	}
	if err := Valid(&record); err != errFolder {
		t.Errorf("a template that isn't open should ask for a folder, not give %v", err)
	}
}

// Whatever a built-in is made for is in its record, so a person's own template says it the same way,
// and what makes no sense is refused.
func TestTemplatesSayWhatTheyAreMadeFor(t *testing.T) {
	t.Parallel()
	for _, s := range systemTemplates {
		e := builtInEntry(s)
		if got, ok := templateOf(e); !ok || !reflect.DeepEqual(got, s) {
			t.Errorf("%s reads from its record as %+v", s.ID, got)
		}
		if err := Valid(&e); err != nil {
			t.Errorf("%s: %v", s.ID, err)
		}
		if s.Kind == "animate" && (s.Modifier || s.Group == GroupPeople) && s.Speech == "" {
			t.Errorf("%s leaves its speech to be read from its words", s.ID)
		}
	}
	for data, ok := range map[string]bool{
		`"modifier":true,"needs":"cuts","opposes":"other","speech":"silent"`: true,
		`"group":"Camera","pick":true`:                                       true,
		`"modifier":true,"needs":"smell"`:                                    false,
		`"modifier":true,"speech":"loud"`:                                    false,
		`"modifier":true,"opposes":"own"`:                                    false,
		`"modifier":true,"pick":true`:                                        false,
		`"group":"Camera","aspect":"tall"`:                                   false,
	} {
		e := records.Entry{Kind: "styles", ID: "own", Name: "Own", Data: json.RawMessage(`{"kind":"animate","instruction":"Sway.",` + data + `}`)}
		if err := Valid(&e); (err == nil) != ok {
			t.Errorf("%s: %v", data, err)
		}
	}
	one, other := Template{ID: "one", Opposes: "other"}, Template{ID: "other"}
	if !one.Clashes(other) || !other.Clashes(one) || other.Clashes(Template{ID: "third"}) {
		t.Error("a modifier should clash with the one it opposes, whichever says so")
	}
}
