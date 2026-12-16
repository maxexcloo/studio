package dream

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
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
			t.Fatalf("Compare As On/Off in the Library should decide: %+v", x)
		}
	}
}

func TestComparisonSidesDifferInOneWay(t *testing.T) {
	t.Parallel()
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
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k.subjects, err = subjectRecords(ctx, tx, a.ID); return err }); err != nil {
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

// Without the list of uncensored LoRAs (here the Library's table is missing), Dream offers none.
func TestLoRACatalogueFailsClosed(t *testing.T) {
	t.Parallel()
	db, a := dreamStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := &service{Store: db, Radiance: radiance.New(upstream.URL, "fixture")}
	a.Access.Features = map[string]bool{"loras": true}
	if got := s.loraCatalogue(t.Context(), a, []string{radiancefake.ImageModel}); len(got) != 0 {
		t.Fatalf("offered LoRAs without knowing which are uncensored: %v", got)
	}
	a.Access.Features["uncensoredModels"] = true
	if got := s.loraCatalogue(t.Context(), a, []string{radiancefake.ImageModel}); len(got[radiancefake.ImageModel]) == 0 {
		t.Fatalf("an account with uncensored access lost its LoRAs: %v", got)
	}
}

// A distilled model runs only at the steps and guidance it was trained for; a guided one compares
// guidance a third either side of its card's default.
func TestDistilledModelsKeepTheirStepsAndGuidance(t *testing.T) {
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
	if sides(guided, "steps") == nil || fmt.Sprint(sides(guided, "cfg")) != "[Guidance 2 Guidance 3 Guidance 4]" {
		t.Fatalf("a guided model should compare steps and guidance on its card's scale: %v %v", sides(guided, "steps"), sides(guided, "cfg"))
	}
	distilled := learnt{guidance: map[string]float64{"a": 3}, distilled: map[string]bool{"a": true}}
	if sides(distilled, "steps") != nil || sides(distilled, "cfg") != nil {
		t.Fatal("a distilled model was compared on steps or guidance")
	}
	params := map[string]any{"num_inference_steps": 8.0}
	scores := map[string]float64{"steps:a:4": 3, "cfg:a:2": 3}
	prefer(params, "a", scores, nil, 1, mix{}, true)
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

// Dream chooses only LoRAs recorded for the model's family, and never an acceleration LoRA.
func TestDreamChoosesLoRAsMadeForTheModel(t *testing.T) {
	t.Parallel()
	k := library.LoRAs{"ink": {Family: "krea2", Role: library.RoleStyle}, "dmd": {Family: "krea2", Role: library.RoleSpeed},
		"moss_skin": {Family: "moss_image"}}
	got := suited(map[string][]string{"m": {"ink", "dmd", "moss_skin", "unrecorded"}}, k, map[string]string{"m": "Krea2"})
	if fmt.Sprint(got["m"]) != "[ink]" {
		t.Fatalf("wrong LoRAs to choose from: %v", got)
	}
}

// Radiance refuses a LoRA of another family, one whose modules aren't the model's, and every Studio
// LoRA on a model that takes none; a LoRA with no recorded family stays off.
func TestRequestsKeepOnlyLoRAsTheirModelTakes(t *testing.T) {
	t.Parallel()
	k := library.LoRAs{"ink": {Family: "krea2"}, "moss_skin": {Family: "moss_image"}, "other_base": {Family: "krea2"}}
	fits := func(name string) bool { return name != "other_base" }
	for family, want := range map[string]int{"krea2": 1, "flux3": 0, "": 0} {
		params := map[string]any{"loras": []lora{{Name: "ink", Weight: 1}, {Name: "unrecorded", Weight: 1}, {Name: "moss_skin", Weight: 1},
			{Name: "other_base", Weight: 1}}}
		fitLoRAs(params, k, "a gum tree", family, fits)
		raw, _ := json.Marshal(params["loras"])
		var kept []lora
		_ = json.Unmarshal(raw, &kept)
		if len(kept) != want {
			t.Errorf("a model of family %q kept %v", family, kept)
		}
	}
}
