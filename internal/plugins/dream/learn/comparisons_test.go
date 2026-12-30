package learn

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestEnhancersAreComparedOnlyOnOrOff(t *testing.T) {
	t.Parallel()
	source := Base{Model: "a", Params: map[string]any{}}
	catalogue := map[string][]string{"a": {"add_detail", "ink"}}
	rng := dreamtest.Seeded()
	for range 50 {
		for _, x := range ComparisonAxes(source, []string{"a"}, catalogue, nil, Learnt{}, rng) {
			switch x.Name {
			case "lora":
				if x.Subject != "lora:add_detail" || x.third != nil || x.sides[0].Label != "With Add Detail" || x.sides[1].Label != "Without Add Detail" {
					t.Fatalf("an enhancer should be compared with and without it: %+v", x)
				}
			case "strength":
				if x.Subject != "strength:ink" {
					t.Fatalf("an enhancer's strength should never be compared: %+v", x)
				}
			}
		}
	}
	for _, x := range ComparisonAxes(source, []string{"a"}, catalogue, nil, Learnt{LoRAs: loras.LoRAs{"add_detail": {}, "ink": {OnOff: true}}}, dreamtest.Seeded()) {
		if x.Name == "strength" && x.Subject != "strength:add_detail" {
			t.Fatalf("Compare as On/Off in the Library should decide: %+v", x)
		}
	}
}

// With a chat model to reword it, a base's prompt is compared as written and reworded, all else alike.
func TestWordingIsComparedWhereAWriterCanRewordIt(t *testing.T) {
	source := Base{Model: "a", Prompt: "a lantern", Params: map[string]any{"guidance_scale": 4.0}}
	wording := func(k Learnt) []Axis {
		return slices.DeleteFunc(ComparisonAxes(source, []string{"a"}, nil, nil, k, dreamtest.Seeded()), func(x Axis) bool { return x.Name != "wording" })
	}
	if axes := wording(Learnt{}); len(axes) != 0 {
		t.Fatalf("wording can't be compared without a writer: %+v", axes)
	}
	axes := wording(Learnt{Reword: true})
	if len(axes) != 1 || len(axes[0].sides) != 2 || axes[0].third != nil || Differences(axes[0].sides[0], axes[0].sides[1], nil) != 0 ||
		axes[0].weight >= axisWeights["lora"] {
		t.Fatalf("wording should be an occasional comparison of two sides with the same settings: %+v", axes)
	}
}

func TestComparisonSidesDifferInOneWay(t *testing.T) {
	// Not parallel: it swaps the process's logger to read what was logged.
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	source := Base{Model: "a", Params: map[string]any{}}
	rng := dreamtest.Seeded()
	for _, catalogue := range [][]string{{"ink", "glow"}, {"ink_style", "glow_style"}} {
		for range 50 {
			for _, x := range ComparisonAxes(source, []string{"a"}, map[string][]string{"a": catalogue}, nil, Learnt{}, rng) {
				sides := x.sides
				if x.third != nil {
					sides = append(sides, *x.third)
				}
				for i, a := range sides {
					for _, b := range sides[i+1:] {
						if n := Differences(a, b, nil); n != 1 {
							t.Fatalf("%s and %s should differ in one way, not %d", a.Label, b.Label, n)
						}
					}
				}
				if len(StackOf(sides[1].Params["loras"])) > 1 && catalogue[0] == "ink_style" {
					t.Fatalf("two style LoRAs should never stack: %+v", sides)
				}
			}
		}
	}
	if !strings.Contains(logs.String(), "Dream reshaped a comparison") {
		t.Errorf("a mix whose third side differs in two ways should be reshaped and logged: %s", logs.String())
	}
}

func TestComparisonsWithoutAPreferenceSettleTheirSubject(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, choices := range [][]string{{"pass", "pass"}, {"keep", "keep"}, {"pass", "pass"}, {"keep", "pass"}} {
			card := dreamtest.ComparisonCard(t, tx, a.ID, "decided", "lora:ink", int64(i+1)*60000, nil)
			for _, choice := range choices {
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, dreamtest.MediaRow(t, tx, a.ID, nil), choice); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var k Learnt
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k.Subjects, _, err = SubjectRecords(ctx, tx, a.ID); return err }); err != nil {
		t.Fatal(err)
	}
	if !k.Subjects["lora:ink"].settled() {
		t.Fatalf("three comparisons in a row without a preference should settle ink: %v", k.Subjects)
	}
	source := Base{Model: "a", Params: map[string]any{}}
	for _, x := range ComparisonAxes(source, []string{"a"}, map[string][]string{"a": {"ink", "glow"}}, nil, k, dreamtest.Seeded()) {
		if x.Name == "lora" && x.Subject != "lora:glow" {
			t.Fatalf("a settled LoRA should not be compared on or off: %+v", x)
		}
	}
}

// Without the lists of uncensored and unreviewed LoRAs (here the Library's table is missing), Dream
// offers none; a pause stops the read between Radiance's answers.
func TestLoRACatalogueFailsClosed(t *testing.T) {
	t.Parallel()
	db, a := dreamtest.DreamStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")})
	a.Access.Features = map[string]bool{"loras": true}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO dream_accounts(account_id,paused,status,settings,version) VALUES (?,0,'learning','{}',1)", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LoRACatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got) != 0 {
		t.Fatalf("offered LoRAs without knowing which are uncensored: %v, %v", got, err)
	}
	a.Access.Features["uncensoredModels"] = true
	if got, err := s.LoRACatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got) != 0 {
		t.Fatalf("offered LoRAs without knowing which are unreviewed: %v, %v", got, err)
	}
	if err := library.Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if got, err := s.LoRACatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got[radiancefake.ImageModel]) == 0 {
		t.Fatalf("an account with uncensored access lost its LoRAs: %v, %v", got, err)
	}
	if got, err := s.LoRACatalogue(t.Context(), a, 2, []string{radiancefake.ImageModel}); !errors.Is(err, core.ErrConflict) {
		t.Fatalf("a changed Dream went on reading LoRAs: %v, %v", got, err)
	}
}

// Dream never compares steps; a guided model compares guidance a third either side of its card's
// default, and a distilled one keeps the guidance it was trained for.
func TestDistilledModelsKeepTheirGuidance(t *testing.T) {
	t.Parallel()
	source := Base{Model: "a", Params: map[string]any{"num_inference_steps": 30.0}}
	sides := func(k Learnt, name string) []string {
		for _, x := range ComparisonAxes(source, []string{"a"}, nil, nil, k, dreamtest.Seeded()) {
			if x.Name == name {
				var out []string
				for _, side := range append(x.sides, derefSide(x.third)...) {
					out = append(out, side.Label)
				}
				slices.Sort(out)
				return out
			}
		}
		return nil
	}
	guided := Learnt{Guidance: map[string]float64{"a": 3}}
	if sides(guided, "steps") != nil || fmt.Sprint(sides(guided, "cfg")) != "[Guidance 2 Guidance 3 Guidance 4]" {
		t.Fatalf("a guided model should compare guidance on its card's scale and never steps: %v %v", sides(guided, "steps"), sides(guided, "cfg"))
	}
	distilled := Learnt{Guidance: map[string]float64{"a": 3}, Distilled: map[string]bool{"a": true}}
	if sides(distilled, "cfg") != nil {
		t.Fatal("a distilled model was compared on guidance")
	}
	params := map[string]any{"num_inference_steps": 8.0}
	scores := map[string]float64{"steps:a:4": 3, "cfg:a:2": 3}
	Prefer(params, "a", nil, Learnt{Scores: scores, Distilled: map[string]bool{"a": true}}, 1, Mix{}, dreamtest.Seeded())
	if params["num_inference_steps"] != 8.0 || params["guidance_scale"] != nil {
		t.Fatalf("a distilled model took learnt steps or guidance: %v", params)
	}
}

func derefSide(s *wire.Side) []wire.Side {
	if s == nil {
		return nil
	}
	return []wire.Side{*s}
}

// Dream never chooses an acceleration or edit LoRA.
func TestDreamChoosesLoRAsMadeForTheModel(t *testing.T) {
	t.Parallel()
	k := loras.LoRAs{"ink": {Role: loras.RoleStyle}, "dmd": {Role: loras.RoleSpeed}, "widen": {Role: loras.RoleEdit}}
	got := Suited(map[string][]string{"m": {"ink", "dmd", "unrecorded", "widen"}}, k)
	if fmt.Sprint(got["m"]) != "[ink unrecorded]" {
		t.Fatalf("wrong LoRAs to choose from: %v", got)
	}
}

// Radiance refuses a LoRA whose modules aren't the model's, and every Studio LoRA on a model that
// takes none.
func TestRequestsKeepOnlyLoRAsTheirModelTakes(t *testing.T) {
	t.Parallel()
	fits := func(stack []string) bool { return !slices.Contains(stack, "other_base") }
	for family, want := range map[string]int{"krea2": 2, "": 0} {
		params := map[string]any{"loras": []wire.LoRA{{Name: "ink", Weight: 1}, {Name: "unrecorded", Weight: 1}, {Name: "other_base", Weight: 1}}}
		FitLoRAs(params, loras.LoRAs{}, "a gum tree", family, fits)
		raw, _ := json.Marshal(params["loras"])
		var kept []wire.LoRA
		_ = json.Unmarshal(raw, &kept)
		if len(kept) != want {
			t.Errorf("a model of family %q kept %v", family, kept)
		}
	}
}

// A LoRA's strengths keep to its record's range: its default, what Taste learnt and the strengths
// Dream compares.
func TestLoRAStrengthsKeepToTheRecordsRange(t *testing.T) {
	t.Parallel()
	k := loras.LoRAs{"grain": {StrengthRange: []float64{.4, .8}}, "detail": {Strength: .5}}
	l := Learnt{LoRAs: k}
	if l.Recorded("grain").Weight != .8 || l.Recorded("detail").Weight != .5 || l.Recorded("plain").Weight != 1 {
		t.Fatalf("defaults: %v %v %v", l.Recorded("grain"), l.Recorded("detail"), l.Recorded("plain"))
	}
	if fmt.Sprint(ladder(k, "grain")) != "[0.4 0.5 0.6 0.7 0.8]" || fmt.Sprint(ladder(k, "plain")) != fmt.Sprint(strengthLadder) {
		t.Fatalf("ladders: %v %v", ladder(k, "grain"), ladder(k, "plain"))
	}
	params := map[string]any{}
	Prefer(params, "m", []string{"grain"}, Learnt{Scores: map[string]float64{"lora:grain": 1, "strength:grain@1.2": 1}, LoRAs: k}, 0, Mix{}, dreamtest.Seeded())
	if got := StackOf(params["loras"]); len(got) != 1 || got[0].Weight != .8 {
		t.Fatalf("a learnt strength past the range should be held to it: %v", got)
	}
}

// Dream starts a LoRA from the strength the account's own work usually loads it at, within its
// record's range, and weighs it more on the models that work loads it on; Dream's own results and
// deleted ones say nothing.
func TestLoRAsStartFromTheAccountsOwnUse(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	k := Learnt{LoRAs: loras.LoRAs{"grain": {Strength: 1}, "glow": {StrengthRange: []float64{.4, .8}}}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, m := range []struct {
			origin, model, lora string
			strength            float64
			deleted             bool
		}{
			{"composer", "a", "grain", .6, false}, {"chat", "a", "grain", .7, false}, {"mcp", "b", "grain", .9, false},
			{"dream", "b", "grain", 1.4, false}, {"composer", "b", "grain", 1.4, true}, {"composer", "a", "glow", 1.2, false},
		} {
			var id int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,settings,deleted_at)
				VALUES (?,'image','x',1,1,0,'image/png','fixture',?,0,?,json_object('loras',json_array(json_object('name',?,'strength',?))),iif(?,1,NULL))
				RETURNING id`, a.ID, m.model, m.origin, m.lora, m.strength, m.deleted).Scan(&id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO media_loras(media_id,account_id,name) VALUES (?,?,?) ON CONFLICT DO NOTHING", id, a.ID, m.lora); err != nil {
				return err
			}
		}
		var err error
		k.Own, err = OwnLoRAs(ctx, tx, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if k.Recorded("grain").Weight != .7 || k.Recorded("glow").Weight != .8 {
		t.Fatalf("strengths should start from the account's usual ones, within the record's range: %v %v", k.Recorded("grain"), k.Recorded("glow"))
	}
	if on, off := k.paired("grain", "a"), k.paired("grain", "c"); on <= k.paired("grain", "b") || off != 1 || k.paired("plain", "a") != 1 {
		t.Fatalf("a LoRA should weigh more on the models the account loads it on: %v %v", on, off)
	}
	params := map[string]any{}
	k.Scores = map[string]float64{"lora:grain": 1, "strength:grain@1.2": 1}
	Prefer(params, "a", []string{"grain"}, k, 0, Mix{}, dreamtest.Seeded())
	if got := StackOf(params["loras"]); len(got) != 1 || got[0].Weight != 1.2 {
		t.Fatalf("a strength comparisons favoured still comes first: %v", got)
	}
}

// A mix is compared only once Radiance has confirmed its LoRAs together; until then the first is
// compared with and without it, and no side loads a stack Radiance hasn't confirmed.
func TestComparisonsLoadOnlyConfirmedLoRAStacks(t *testing.T) {
	t.Parallel()
	source := Base{Model: "a", Params: map[string]any{}}
	catalogue := map[string][]string{"a": {"ink", "glow"}}
	mixes := func(pairs bool) (mixed, plain int) {
		k := Learnt{Fits: func(_ string, stack []string) bool { return pairs || len(stack) == 1 }}
		rng := dreamtest.Seeded()
		for range 50 {
			for _, x := range ComparisonAxes(source, []string{"a"}, catalogue, nil, k, rng) {
				for _, s := range x.sides {
					if !k.Fits(s.Model, Names(StackOf(s.Params["loras"]))) && len(StackOf(s.Params["loras"])) > 0 {
						t.Fatalf("a side loads an unconfirmed stack: %+v", s)
					}
				}
				if x.Name == "lora" && x.Question == "Which LoRA mix?" {
					mixed++
				} else if x.Name == "lora" {
					plain++
				}
			}
		}
		return mixed, plain
	}
	if mixed, _ := mixes(true); mixed == 0 {
		t.Fatal("a confirmed mix should be compared")
	}
	if mixed, plain := mixes(false); mixed != 0 || plain == 0 {
		t.Fatalf("an unconfirmed mix should stay a comparison with and without its first LoRA: %d mixes, %d plain", mixed, plain)
	}
}

func TestFarApartDealsUnlikeBasesNext(t *testing.T) {
	t.Parallel()
	got := farApart([]Base{
		{ID: 1, Model: "a", vector: []float32{1, 0}},
		{ID: 2, Model: "a", vector: []float32{1, 0}},
		{ID: 3, Model: "a", vector: []float32{0, 1}},
	})
	if got[0].ID != 1 || got[1].ID != 3 {
		t.Fatalf("a base unlike the first should come before one the same as it: %v", []int64{got[0].ID, got[1].ID, got[2].ID})
	}
}
