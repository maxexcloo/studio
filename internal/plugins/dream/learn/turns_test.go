package learn

import (
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

// lined plays cards of one kind through the line: each LoRA card's writer loads pick of those offered. It
// answers what each card loaded, "" for none.
func lined(m Mix, catalogue []string, cards int, pick func(offered []string) string, rng *rand.Rand) (loaded []string) {
	m.Turns = Turns{Offered: map[string]int{}, Loaded: map[string]int{}}
	for range cards {
		var offered []string
		if m.TakesLoRA(1) {
			offered = m.NextLoRAs(catalogue, 3, rng)
			// As the card's offer is.
			rng.Shuffle(len(offered), func(i, j int) { offered[i], offered[j] = offered[j], offered[i] })
		}
		for _, at := range []map[string]int{m.Turns.Offered, m.Turns.Loaded} {
			for key := range at {
				at[key]++
			}
		}
		if len(offered) == 0 {
			loaded, m.Turns.Plain = append(loaded, ""), m.Turns.Plain+1
			continue
		}
		name := pick(offered)
		loaded, m.Turns.Plain = append(loaded, name), 0
		for _, name := range offered {
			m.Turns.Offered[name] = 0
		}
		if name != "" {
			m.Turns.Loaded[name] = 0
		}
	}
	return loaded
}

// Over a month of cards every LoRA gets turns, a liked one more than another but never most, none comes back
// while it rests, and most cards have none, whether many fit the model or few and whichever the writer favours.
func TestLoRAsTakeTurnsOverAMonth(t *testing.T) {
	t.Parallel()
	for _, count := range []int{3, 8, 40} {
		for name, pick := range map[string]func([]string) string{
			"the first offered": func(offered []string) string { return offered[0] },
			"its favourite": func(offered []string) string {
				if slices.Contains(offered, "l0") {
					return "l0"
				}
				return offered[0]
			},
			"none at times": func(offered []string) string {
				if offered[0] == "l1" {
					return ""
				}
				return offered[0]
			},
		} {
			var catalogue []string
			for i := range count {
				catalogue = append(catalogue, fmt.Sprint("l", i))
			}
			m := Mix{Judged: map[string]Tally{"lora:l0": {9, 10}, "lora:l1": {4, 10}}}
			loaded := lined(m, catalogue, 3000, pick, dreamtest.Seeded())
			seen, last, taken := map[string]int{}, map[string]int{}, 0
			for card, lora := range loaded {
				if lora == "" {
					continue
				}
				if at, before := last[lora]; before && card-at <= loraRest {
					t.Fatalf("%d LoRAs, %s: %s came back after %d cards", count, name, lora, card-at)
				}
				last[lora] = card
				taken++
				seen[lora]++
			}
			if share := float64(taken) / float64(len(loaded)); share > 1./loraEvery+.01 || count > 3 && share < .2 || share < .05 {
				t.Errorf("%d LoRAs, %s: %.0f%% of cards load one", count, name, 100*share)
			}
			if count > 3 && seen["l0"]*4 > taken {
				t.Errorf("%d LoRAs, %s: the liked one is on %d of %d", count, name, seen["l0"], taken)
			}
			if count > 3 && (len(seen) < count-1 || name == "the first offered" && seen["l0"] <= seen["l2"]) {
				t.Errorf("%s: %d of %d LoRAs had a turn, the liked one %d and another %d", name, len(seen), count, seen["l0"], seen["l2"])
			}
		}
	}
}

// Taste leaning to LoRAs gives them every other card, and leaning away none.
func TestTasteSaysHowManyCardsAreALoRAs(t *testing.T) {
	t.Parallel()
	for lean, want := range map[float64][]bool{1: {false, false, true}, 2: {false, true, true}, .5: {false, false, false}} {
		for plain, takes := range want {
			if got := (Mix{Turns: Turns{Plain: plain}}).TakesLoRA(lean); got != takes {
				t.Errorf("after %d plain cards, leaning %v: %t", plain, lean, got)
			}
		}
	}
}

// Those never tried go first, then those that waited longest; one liked poorly, one Taste never wants and one
// that rests don't come up.
func TestTheLineSkipsWhatDreamMayNotChoose(t *testing.T) {
	t.Parallel()
	m := Mix{Judged: map[string]Tally{"lora:poor": {1, 20}}, Turns: Turns{Offered: map[string]int{"early": 40, "late": 2, "resting": 9}, Loaded: map[string]int{"early": 40, "resting": 9}},
		Lean: Leaning{Steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "loras", ID: "never", Never: true}}}}}}
	if got := m.NextLoRAs([]string{"late", "poor", "resting", "never", "early", "fresh"}, 9, dreamtest.Seeded()); !slices.Equal(got, []string{"fresh", "early", "late"}) {
		t.Errorf("in line: %v", got)
	}
}

// The line is read from what writers were offered and what results and comparison sides load, not from cards
// withdrawn or failed.
func TestTheLineIsReadFromCards(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	card := func(status, inputs, request string) {
		id := g.Card("image", "taste", status, map[string]any{"inputs": inputs})
		if request != "" {
			job := g.Add("jobs", map[string]any{"kind": "image", "model": "m", "request": request, "status": "done", "created_at": 0, "updated_at": 0})
			g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, job)
		}
	}
	card("decided", `{}`, `{"loras":[{"name":"ink","weight":1}]}`)
	card("decided", `{}`, `{}`)
	card("ready", `{"sides":[{"label":"a","params":{"loras":[{"name":"grain","weight":1}]}},{"label":"b"}]}`, "")
	card("decided", `{"offeredLoras":["glow","ink"]}`, `{}`)
	card("withdrawn", `{"offeredLoras":["gone"]}`, "")
	card("failed", `{"offeredLoras":["gone"]}`, "")
	card("decided", `{}`, `{"prompt":"p"}`)
	card("pending", `{}`, "")
	// A project's own LoRA rests as any does, but takes nobody's turn.
	project := g.Add("dream_projects", map[string]any{"name": "pier", "description": "", "styles": "", "avoid": "", "enabled": 1})
	g.Card("image", "project", "pending", map[string]any{"project_id": project, "inputs": `{"params":{"loras":[{"name":"moss","weight":1}]}}`})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		got, err := readTurns(ctx, tx, g.A.ID, "image")
		if want := (Turns{Plain: 2, Offered: map[string]int{"moss": 0, "glow": 3, "ink": 3, "grain": 4}, Loaded: map[string]int{"moss": 0, "grain": 4, "ink": 6}}); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("read %v, want %v", got, want)
		}
		return err
	})
}

// A LoRA that rests is in no comparison, and its rest over it is again.
func TestARestingLoRAIsNotCompared(t *testing.T) {
	t.Parallel()
	compared := func(since int) (loads bool) {
		k := Learnt{Mix: &Mix{Turns: Turns{Loaded: map[string]int{"ink": since}}}}
		for _, x := range ComparisonAxes(Base{Model: "a"}, []string{"a"}, map[string][]string{"a": {"ink", "glow"}}, k, dreamtest.Seeded()) {
			for _, side := range append(x.sides, derefSide(x.third)...) {
				loads = loads || slices.Contains(Names(StackOf(side.Params["loras"])), "ink")
			}
		}
		return loads
	}
	if compared(loraRest - 1) {
		t.Error("a comparison brings back a LoRA that rests")
	}
	if !compared(loraRest) {
		t.Error("a LoRA isn't compared once it has rested")
	}
}
