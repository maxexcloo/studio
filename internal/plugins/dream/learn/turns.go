package learn

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"math/rand/v2"
	"slices"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/database"
)

// LoRAs take turns. One card in loraEvery is a LoRA's, or in eagerEvery where Taste leans to them, and the
// rest have none. Its writer is offered those that have waited longest; being offered sends a LoRA to the back
// of the line, whether or not the writer loads it, and one loaded rests for the next loraRest cards, even
// where that leaves none to offer. Being liked counts each card waited favouredTurns times, which earns more
// turns and never most of them.
const (
	loraEvery     = 3
	eagerEvery    = 2
	loraRest      = 18
	favouredTurns = 2
	// favouredAfter is how many judged results say whether a LoRA is liked.
	favouredAfter = 3
	// turnCards is how many of the latest cards of a kind the line is read from; a LoRA none of them took
	// waits as long as that.
	turnCards = 300
)

// Turns is where the line of LoRAs stands, by a kind's latest cards.
type Turns struct {
	// Plain is how many of the latest cards in a row took no LoRA, leaving out a project's that loaded its own.
	Plain int
	// Offered and Loaded are how many cards were written since the latest that was offered, or that loaded, each.
	Offered, Loaded map[string]int
}

// readTurns reads the line from what each card's writer was offered and what its results and sides load.
func readTurns(ctx context.Context, tx *sql.Tx, account int64, kind string) (Turns, error) {
	t := Turns{Offered: map[string]int{}, Loaded: map[string]int{}}
	rows, err := tx.QueryContext(ctx, `SELECT c.inputs,c.project_id IS NOT NULL,(SELECT json_group_array(json(coalesce(j.request->'$.loras','[]'))) FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id)
		FROM dream_cards c WHERE c.account_id=? AND c.kind=? AND c.source!='character' AND c.status NOT IN ('withdrawn','failed') ORDER BY c.id DESC LIMIT ?`, account, kind, turnCards)
	if err != nil {
		return t, err
	}
	card, taken := 0, false
	_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var inputs, made []byte
		var project bool
		if err := rows.Scan(&inputs, &project, &made); err != nil {
			return none, err
		}
		in := wire.ReadInputs(inputs)
		var stacks []any
		if err := json.Unmarshal(made, &stacks); err != nil {
			return none, err
		}
		stacks = append(stacks, in.Params["loras"])
		for _, side := range in.Sides {
			stacks = append(stacks, side.Params["loras"])
		}
		var loaded []string
		for _, stack := range stacks {
			loaded = append(loaded, Names(StackOf(stack))...)
		}
		if len(loaded)+len(in.Offered) == 0 {
			if !taken {
				t.Plain++
			}
			card++
			return none, nil
		}
		// A project loads its own whosever turn it is, so nobody else's is used up.
		taken = taken || !project || len(in.Offered) > 0
		since := func(at map[string]int, names []string) {
			for _, name := range names {
				if _, later := at[name]; !later {
					at[name] = card
				}
			}
		}
		since(t.Loaded, loaded)
		since(t.Offered, append(loaded, in.Offered...))
		card++
		return none, nil
	})
	return t, err
}

// TakesLoRA reports whether the next card is a LoRA's, lean being how much Taste leans to results with them.
func (m Mix) TakesLoRA(lean float64) bool {
	every := loraEvery
	if lean > 1 {
		every = eagerEvery
	}
	return lean >= 1 && m.Turns.Plain >= every-1
}

// Rests reports whether a LoRA was loaded too lately to come up again.
func (m Mix) Rests(name string) bool {
	since, loaded := m.Turns.Loaded[name]
	return loaded && since < loraRest
}

// waited is how long a LoRA has waited for its turn.
func (m Mix) waited(name string) int {
	since, offered := m.Turns.Offered[name]
	if !offered {
		since = turnCards
	}
	if t := m.Judged["lora:"+name]; m.Lean.of("lora:"+name) > 1 || t.Total >= favouredAfter && 2*t.Liked >= t.Total {
		since *= favouredTurns
	}
	return since
}

// inTurn orders LoRAs by how long they have waited, longest first, keeping the order of those that waited as
// long.
func (m Mix) inTurn(a, b string) int { return cmp.Compare(m.waited(b), m.waited(a)) }

// LongestWaiting is the one of LoRAs that has waited longest, the first of those that waited as long.
func (m Mix) LongestWaiting(names []string) string { return slices.MinFunc(names, m.inTurn) }

// NextLoRAs are up to n of a catalogue's LoRAs in line that Dream may choose (Offers) and that don't rest.
func (m Mix) NextLoRAs(catalogue []string, n int, rng *rand.Rand) []string {
	next := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool { return !m.Offers(name) || m.Rests(name) })
	// Those that waited as long, as all do at first, have no order.
	rng.Shuffle(len(next), func(i, j int) { next[i], next[j] = next[j], next[i] })
	slices.SortStableFunc(next, m.inTurn)
	return next[:min(n, len(next))]
}
