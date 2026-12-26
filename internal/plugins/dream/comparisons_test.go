package dream

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestEnhancersAreComparedOnlyOnOrOff(t *testing.T) {
	t.Parallel()
	source := base{model: "a", params: map[string]any{}}
	catalogue := map[string][]string{"a": {"add_detail", "ink"}}
	rng := seeded()
	for range 50 {
		for _, x := range comparisonAxes(source, []string{"a"}, catalogue, nil, learnt{}, rng) {
			switch x.name {
			case "lora":
				if x.subject != "lora:add_detail" || x.third != nil || x.sides[0].Label != "With add_detail" || x.sides[1].Label != "Without add_detail" {
					t.Fatalf("an enhancer should be compared with and without it: %+v", x)
				}
			case "strength":
				if x.subject != "strength:ink" {
					t.Fatalf("an enhancer's strength should never be compared: %+v", x)
				}
			}
		}
	}
	for _, x := range comparisonAxes(source, []string{"a"}, catalogue, nil, learnt{loras: library.LoRAs{"add_detail": {}, "ink": {OnOff: true}}}, seeded()) {
		if x.name == "strength" && x.subject != "strength:add_detail" {
			t.Fatalf("Compare as On/Off in the Library should decide: %+v", x)
		}
	}
}

// With a chat model to reword it, a base's prompt is compared as written and reworded, all else alike.
func TestWordingIsComparedWhereAWriterCanRewordIt(t *testing.T) {
	source := base{model: "a", prompt: "a lantern", params: map[string]any{"guidance_scale": 4.0}}
	wording := func(k learnt) []axis {
		return slices.DeleteFunc(comparisonAxes(source, []string{"a"}, nil, nil, k, seeded()), func(x axis) bool { return x.name != "wording" })
	}
	if axes := wording(learnt{}); len(axes) != 0 {
		t.Fatalf("wording can't be compared without a writer: %+v", axes)
	}
	axes := wording(learnt{reword: true})
	if len(axes) != 1 || len(axes[0].sides) != 2 || axes[0].third != nil || differences(axes[0].sides[0], axes[0].sides[1], nil) != 0 ||
		axes[0].weight >= axisWeights["lora"] {
		t.Fatalf("wording should be an occasional comparison of two sides with the same settings: %+v", axes)
	}
}

func TestComparisonSidesDifferInOneWay(t *testing.T) {
	// Not parallel: it swaps the process's logger to read what was logged.
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	source := base{model: "a", params: map[string]any{}}
	rng := seeded()
	for _, catalogue := range [][]string{{"ink", "glow"}, {"ink_style", "glow_style"}} {
		for range 50 {
			for _, x := range comparisonAxes(source, []string{"a"}, map[string][]string{"a": catalogue}, nil, learnt{}, rng) {
				sides := x.sides
				if x.third != nil {
					sides = append(sides, *x.third)
				}
				for i, a := range sides {
					for _, b := range sides[i+1:] {
						if n := differences(a, b, nil); n != 1 {
							t.Fatalf("%s and %s should differ in one way, not %d", a.Label, b.Label, n)
						}
					}
				}
				if len(stackOf(sides[1].Params["loras"])) > 1 && catalogue[0] == "ink_style" {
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
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, choices := range [][]string{{"pass", "pass"}, {"keep", "keep"}, {"pass", "pass"}, {"keep", "pass"}} {
			card := comparisonCard(t, tx, a.ID, "decided", "lora:ink", int64(i+1)*60000, nil)
			for _, choice := range choices {
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, mediaRow(t, tx, a.ID, nil), choice); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var k learnt
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k.subjects, _, err = subjectRecords(ctx, tx, a.ID); return err }); err != nil {
		t.Fatal(err)
	}
	if !k.subjects["lora:ink"].settled() {
		t.Fatalf("three comparisons in a row without a preference should settle ink: %v", k.subjects)
	}
	source := base{model: "a", params: map[string]any{}}
	for _, x := range comparisonAxes(source, []string{"a"}, map[string][]string{"a": {"ink", "glow"}}, nil, k, seeded()) {
		if x.name == "lora" && x.subject != "lora:glow" {
			t.Fatalf("a settled LoRA should not be compared on or off: %+v", x)
		}
	}
}

// comparisonCard adds a comparison card; with sides, a job made each side's result, with its vector
// where it has one.
func comparisonCard(t *testing.T, tx *sql.Tx, account int64, status, subject string, age int64, sides [][]float32) int64 {
	t.Helper()
	var card int64
	if err := tx.QueryRow(`INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,decided_at,source,subject)
		VALUES (?1,'pair',?2,'image',?3,'reef','x',0,iif(?3='decided',?4,NULL),'comparison',?5) RETURNING id`,
		account, max(2, len(sides)), status, time.Now().UnixMilli()-age, subject).Scan(&card); err != nil {
		t.Fatal(err)
	}
	for _, vector := range sides {
		media := mediaRow(t, tx, account, vector)
		var job int64
		if err := tx.QueryRow(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','a','{}','done',0,0) RETURNING id`, account).Scan(&job); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("UPDATE media SET job_id=? WHERE id=?", job, media); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
			t.Fatal(err)
		}
	}
	return card
}

// mediaRow adds a staged result, with its vector where it has one.
func mediaRow(t *testing.T, tx *sql.Tx, account int64, vector []float32) int64 {
	t.Helper()
	var id int64
	if err := tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,hidden)
		VALUES (?,'image','x',1,1,0,'image/png','reef','a',0,1) RETURNING id`, account).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if vector != nil {
		raw := make([]byte, 4*len(vector))
		for i, v := range vector {
			binary.LittleEndian.PutUint32(raw[4*i:], math.Float32bits(v))
		}
		if _, err := tx.Exec("INSERT INTO media_vectors VALUES (?,?,'e',?)", id, account, raw); err != nil {
			t.Fatal(err)
		}
	}
	return id
}

// Without the lists of uncensored and unreviewed LoRAs (here the Library's table is missing), Dream
// offers none; a pause stops the read between Radiance's answers.
func TestLoRACatalogueFailsClosed(t *testing.T) {
	t.Parallel()
	db, a := dreamStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := &service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")}
	a.Access.Features = map[string]bool{"loras": true}
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO dream_accounts(account_id,paused,status,settings,version) VALUES (?,0,'learning','{}',1)", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.loraCatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got) != 0 {
		t.Fatalf("offered LoRAs without knowing which are uncensored: %v, %v", got, err)
	}
	a.Access.Features["uncensoredModels"] = true
	if got, err := s.loraCatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got) != 0 {
		t.Fatalf("offered LoRAs without knowing which are unreviewed: %v, %v", got, err)
	}
	if err := library.Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if got, err := s.loraCatalogue(t.Context(), a, 1, []string{radiancefake.ImageModel}); err != nil || len(got[radiancefake.ImageModel]) == 0 {
		t.Fatalf("an account with uncensored access lost its LoRAs: %v, %v", got, err)
	}
	if got, err := s.loraCatalogue(t.Context(), a, 2, []string{radiancefake.ImageModel}); !errors.Is(err, errConflict) {
		t.Fatalf("a changed Dream went on reading LoRAs: %v, %v", got, err)
	}
}

// A finished job leaves its model open, when Dream has Radiance judge the model's LoRAs; what it
// said is kept for the catalogue once the model closes.
func TestLoRAsAreJudgedWhileTheirModelIsOpen(t *testing.T) {
	t.Parallel()
	db, _ := dreamStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := &service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")}
	s.Radiance.Fits = db
	s.judgeLoRAs(t.Context(), radiancefake.ImageModel)
	if got := s.Radiance.KnownLoRAs(t.Context(), radiancefake.ImageModel); !slices.Equal(got, []string{radiancefake.Adapter}) {
		t.Fatalf("known LoRAs %v", got)
	}
}

// Dream never compares steps; a guided model compares guidance a third either side of its card's
// default, and a distilled one keeps the guidance it was trained for.
func TestDistilledModelsKeepTheirGuidance(t *testing.T) {
	t.Parallel()
	source := base{model: "a", params: map[string]any{"num_inference_steps": 30.0}}
	sides := func(k learnt, name string) []string {
		for _, x := range comparisonAxes(source, []string{"a"}, nil, nil, k, seeded()) {
			if x.name == name {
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
	guided := learnt{guidance: map[string]float64{"a": 3}}
	if sides(guided, "steps") != nil || fmt.Sprint(sides(guided, "cfg")) != "[Guidance 2 Guidance 3 Guidance 4]" {
		t.Fatalf("a guided model should compare guidance on its card's scale and never steps: %v %v", sides(guided, "steps"), sides(guided, "cfg"))
	}
	distilled := learnt{guidance: map[string]float64{"a": 3}, distilled: map[string]bool{"a": true}}
	if sides(distilled, "cfg") != nil {
		t.Fatal("a distilled model was compared on guidance")
	}
	params := map[string]any{"num_inference_steps": 8.0}
	scores := map[string]float64{"steps:a:4": 3, "cfg:a:2": 3}
	prefer(params, "a", nil, learnt{scores: scores, distilled: map[string]bool{"a": true}}, 1, mix{}, seeded())
	if params["num_inference_steps"] != 8.0 || params["guidance_scale"] != nil {
		t.Fatalf("a distilled model took learnt steps or guidance: %v", params)
	}
}

func derefSide(s *side) []side {
	if s == nil {
		return nil
	}
	return []side{*s}
}

// Dream never chooses an acceleration or edit LoRA.
func TestDreamChoosesLoRAsMadeForTheModel(t *testing.T) {
	t.Parallel()
	k := library.LoRAs{"ink": {Role: library.RoleStyle}, "dmd": {Role: library.RoleSpeed}, "widen": {Role: library.RoleEdit}}
	got := suited(map[string][]string{"m": {"ink", "dmd", "unrecorded", "widen"}}, k)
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
		params := map[string]any{"loras": []lora{{Name: "ink", Weight: 1}, {Name: "unrecorded", Weight: 1}, {Name: "other_base", Weight: 1}}}
		fitLoRAs(params, library.LoRAs{}, "a gum tree", family, fits)
		raw, _ := json.Marshal(params["loras"])
		var kept []lora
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
	k := library.LoRAs{"grain": {StrengthRange: []float64{.4, .8}}, "detail": {Strength: .5}}
	l := learnt{loras: k}
	if l.recorded("grain").Weight != .8 || l.recorded("detail").Weight != .5 || l.recorded("plain").Weight != 1 {
		t.Fatalf("defaults: %v %v %v", l.recorded("grain"), l.recorded("detail"), l.recorded("plain"))
	}
	if fmt.Sprint(ladder(k, "grain")) != "[0.4 0.5 0.6 0.7 0.8]" || fmt.Sprint(ladder(k, "plain")) != fmt.Sprint(strengthLadder) {
		t.Fatalf("ladders: %v %v", ladder(k, "grain"), ladder(k, "plain"))
	}
	params := map[string]any{}
	prefer(params, "m", []string{"grain"}, learnt{scores: map[string]float64{"lora:grain": 1, "strength:grain@1.2": 1}, loras: k}, 0, mix{}, seeded())
	if got := stackOf(params["loras"]); len(got) != 1 || got[0].Weight != .8 {
		t.Fatalf("a learnt strength past the range should be held to it: %v", got)
	}
}

// Dream starts a LoRA from the strength the account's own work usually loads it at, within its
// record's range, and weighs it more on the models that work loads it on; Dream's own results and
// deleted ones say nothing.
func TestLoRAsStartFromTheAccountsOwnUse(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	k := learnt{loras: library.LoRAs{"grain": {Strength: 1}, "glow": {StrengthRange: []float64{.4, .8}}}}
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
		k.own, err = ownLoRAs(ctx, tx, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if k.recorded("grain").Weight != .7 || k.recorded("glow").Weight != .8 {
		t.Fatalf("strengths should start from the account's usual ones, within the record's range: %v %v", k.recorded("grain"), k.recorded("glow"))
	}
	if on, off := k.paired("grain", "a"), k.paired("grain", "c"); on <= k.paired("grain", "b") || off != 1 || k.paired("plain", "a") != 1 {
		t.Fatalf("a LoRA should weigh more on the models the account loads it on: %v %v", on, off)
	}
	params := map[string]any{}
	k.scores = map[string]float64{"lora:grain": 1, "strength:grain@1.2": 1}
	prefer(params, "a", []string{"grain"}, k, 0, mix{}, seeded())
	if got := stackOf(params["loras"]); len(got) != 1 || got[0].Weight != 1.2 {
		t.Fatalf("a strength comparisons favoured still comes first: %v", got)
	}
}

// A comparison's results load the LoRAs its sides name, and one whose side Radiance would refuse
// the LoRA isn't made rather than run without it.
func TestComparisonSidesKeepTheLoRAsTheyName(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := &service{Store: db, Taste: tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture")}
	families := map[string]string{radiancefake.ImageModel: "fixture"}
	made := func(inputs string) ([]store.Job, error) {
		c := card{Kind: "image", Provider: store.ProviderRadiance, Members: 2, Source: "comparison", Prompt: "a gum tree", Inputs: json.RawMessage(inputs)}
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'pair','image','pending','a gum tree','fixture',0,'comparison',?) RETURNING id`, a.ID, inputs).Scan(&c.ID)
		}); err != nil {
			t.Fatal(err)
		}
		return s.makeJobs(ctx, a, c, []string{radiancefake.ImageModel}, families, nil, 0, leaning{})
	}
	jobsFor := func(name string) ([]store.Job, error) {
		return made(fmt.Sprintf(`{"sides":[{"label":"With","model":%q,"params":{"loras":[{"name":%q,"weight":0.8}]}},{"label":"Without","model":%[1]q,"params":{}}]}`,
			radiancefake.ImageModel, name))
	}
	jobs, err := jobsFor(radiancefake.Adapter)
	if err != nil || len(jobs) != 2 || !carries(jobs[0].Request, []string{radiancefake.Adapter}) || carries(jobs[1].Request, []string{radiancefake.Adapter}) {
		t.Fatalf("the sides should run with and without the LoRA: %+v, %v", jobs, err)
	}
	if _, err := jobsFor("another-base"); !errors.Is(err, errLoRAs) {
		t.Fatalf("a comparison losing its LoRA should not be made: %v", err)
	}
	same := fmt.Sprintf(`{"sides":[{"label":"0.8","model":%q,"params":{"loras":[{"name":%q,"weight":0.8}]}},{"label":"0.8","model":%[1]q,"params":{"loras":[{"name":%[2]q,"weight":0.8}]}}]}`,
		radiancefake.ImageModel, radiancefake.Adapter)
	if _, err := made(same); !errors.Is(err, errSame) {
		t.Fatalf("a comparison whose sides would run the same request should not be made: %v", err)
	}
}

// A mix is compared only once Radiance has confirmed its LoRAs together; until then the first is
// compared with and without it, and no side loads a stack Radiance hasn't confirmed.
func TestComparisonsLoadOnlyConfirmedLoRAStacks(t *testing.T) {
	t.Parallel()
	source := base{model: "a", params: map[string]any{}}
	catalogue := map[string][]string{"a": {"ink", "glow"}}
	mixes := func(pairs bool) (mixed, plain int) {
		k := learnt{fits: func(_ string, stack []string) bool { return pairs || len(stack) == 1 }}
		rng := seeded()
		for range 50 {
			for _, x := range comparisonAxes(source, []string{"a"}, catalogue, nil, k, rng) {
				for _, s := range x.sides {
					if !k.fits(s.Model, names(stackOf(s.Params["loras"]))) && len(stackOf(s.Params["loras"])) > 0 {
						t.Fatalf("a side loads an unconfirmed stack: %+v", s)
					}
				}
				if x.name == "lora" && x.question == "Which LoRA mix?" {
					mixed++
				} else if x.name == "lora" {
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
	got := farApart([]base{
		{id: 1, model: "a", vector: []float32{1, 0}},
		{id: 2, model: "a", vector: []float32{1, 0}},
		{id: 3, model: "a", vector: []float32{0, 1}},
	})
	if got[0].id != 1 || got[1].id != 3 {
		t.Fatalf("a base unlike the first should come before one the same as it: %v", []int64{got[0].id, got[1].id, got[2].id})
	}
}
