package generate

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// planIdeas plans n new image ideas for an account as Dream's planner and writer inputs see them,
// recording each as a card with a job so later ideas balance against it, and returns their briefs
// and the cards' sources.
func planIdeas(t *testing.T, liked []taste.Liked, n int) ([]writer.Writing, []string) {
	t.Helper()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	models := []string{"krea", "moss", "noct", "flux"}
	catalogue := map[string][]string{"krea": {"ink", "film", "glow"}, "moss": {"film", "grain"}, "noct": {}, "flux": {"ink", "pastel"}}
	// What the person judged so far: explore ideas keep a third as often as taste ideas, and no model
	// has enough passes to count as poor.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "CREATE TABLE taste_notes(id INTEGER PRIMARY KEY,account_id INTEGER,text TEXT,created_at INTEGER)"); err != nil {
			return err
		}
		for i := range 36 {
			source, kept := "taste", i%5 < 3
			if i%2 == 0 {
				source, kept = "explore", i%5 == 0
			}
			var card, media int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,decided_by,decided_at)
				VALUES (?,'single','image','decided','judged','x',0,?,'you',?) RETURNING id`, a.ID, source, i).Scan(&card); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image','x',1,1,0,'image/png','judged',?,0) RETURNING id`, a.ID, models[i%len(models)]).Scan(&media); err != nil {
				return err
			}
			choice := "pass"
			if kept {
				choice = "keep"
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rng := rand.New(rand.NewPCG(3, 4))
	var briefs []writer.Writing
	var sources []string
	for i := range n {
		var c wire.Card
		var draft writer.Writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, kind: "image", provider: provenance.ProviderRadiance,
				models: models, catalogue: catalogue, prompts: liked, steering: taste.Steering{On: true}, draft: &draft, rng: rng,
				dropSteers: new(bool), learnt: learn.Learnt{Scores: map[string]float64{}}}
			if err := tx.QueryRowContext(ctx, `SELECT count(*),count(*) FROM dream_cards WHERE account_id=?`, a.ID).Scan(&b.count, &b.kindCount); err != nil {
				return err
			}
			var err error
			if b.mix, err = learn.ReadMix(ctx, tx, a.ID, "image"); err != nil {
				return err
			}
			if c, err = b.idea(); err != nil {
				return err
			}
			return b.history(&draft)
		})
		if err != nil {
			t.Fatal(err)
		}
		var in wire.Inputs
		_ = json.Unmarshal(c.Inputs, &in)
		c = wire.WithInputs(c, in)
		briefs, sources = append(briefs, draft), append(sources, c.Source)
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			var id, job int64
			now := time.Now().UnixMilli()
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single','image','ready',?,'x',?,?,?) RETURNING id`, a.ID, fmt.Sprintf("Idea %d", i), now, c.Source, string(c.Inputs)).Scan(&id); err != nil {
				return err
			}
			request, _ := json.Marshal(map[string]any{"loras": in.Params["loras"]})
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,'image',?,?,'done',?,?) RETURNING id`, a.ID, draft.Model, string(request), now, now).Scan(&job); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, job)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	return briefs, sources
}

// spread counts each value's share of the briefs.
func spread(briefs []writer.Writing, of func(writer.Writing) string) map[string]int {
	out := map[string]int{}
	for _, w := range briefs {
		out[of(w)]++
	}
	return out
}

func report(counts map[string]int) string {
	keys := slices.SortedFunc(maps.Keys(counts), func(x, y string) int { return cmp.Or(counts[y]-counts[x], strings.Compare(x, y)) })
	var parts []string
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%q %d", k, counts[k]))
	}
	return strings.Join(parts, ", ")
}

// A day's 200 new ideas from a person with many likes spread over their liked subjects, models and LoRAs, and two briefs rarely ask for the same thing.
func TestADaysIdeasVary(t *testing.T) {
	t.Parallel()
	var liked []taste.Liked
	for i := range 40 {
		liked = append(liked, taste.Liked{Prompt: fmt.Sprintf("Liked subject %02d in its own scene", i)})
	}
	briefs, sources := planIdeas(t, liked, 200)
	by := map[string]func(writer.Writing) string{
		"basis": func(w writer.Writing) string { return w.Basis },
		"aim":   func(w writer.Writing) string { return w.Aim },
		"model": func(w writer.Writing) string { return w.Model },
		"lora": func(w writer.Writing) string {
			if len(w.LoRAs) > 0 {
				return "explore " + strings.Join(w.LoRAs, "+")
			}
			return strings.Join(learn.Names(w.Offered), "+")
		},
	}
	counts := map[string]int{}
	for _, source := range sources {
		counts[source]++
	}
	t.Logf("source: %s", report(counts))
	for _, name := range slices.Sorted(maps.Keys(by)) {
		t.Logf("%s: %s", name, report(spread(briefs, by[name])))
	}
	// A near duplicate is a brief asking for the same basis, aim and model as one of the 20
	// before it.
	key := func(w writer.Writing) string {
		return strings.Join([]string{w.Basis, w.Aim, w.Model}, "|")
	}
	var near int
	for i, w := range briefs {
		// Ideas that build on nothing are told apart as each is chosen (package ideas).
		if w.Basis == "" {
			continue
		}
		for _, before := range briefs[max(0, i-20):i] {
			if key(before) == key(w) {
				near++
				break
			}
		}
	}
	t.Logf("near duplicates: %d of %d", near, len(briefs))
	bases := spread(slices.DeleteFunc(slices.Clone(briefs), func(w writer.Writing) bool { return w.Basis == "" }), func(w writer.Writing) string { return w.Basis })
	if near > len(briefs)/20 {
		t.Errorf("%d of %d briefs repeat one of the 20 before", near, len(briefs))
	}
	if taste := counts["taste"]; taste > 0 && len(bases) < min(taste, len(liked))*2/3 {
		t.Errorf("%d taste ideas built on only %d of %d liked prompts", taste, len(bases), len(liked))
	}
	for value, n := range spread(briefs, by["model"]) {
		if n > len(briefs)/2 {
			t.Errorf("model %q takes %d of %d ideas", value, n, len(briefs))
		}
	}
}
