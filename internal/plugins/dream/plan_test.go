package dream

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
	"github.com/maxexcloo/studio/internal/store"
)

// planIdeas plans n new image ideas for an account as Dream's planner and writer inputs see them,
// recording each as a card with a job so later ideas balance against it, and returns their briefs
// and the cards' sources.
func planIdeas(t *testing.T, liked []taste.Liked, n int) ([]writing, []string) {
	t.Helper()
	ctx := t.Context()
	db, a := dreamStore(t)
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
		if _, err := tx.ExecContext(ctx, "CREATE TABLE taste_profiles(account_id INTEGER PRIMARY KEY,value TEXT)"); err != nil {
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
	var briefs []writing
	var sources []string
	for i := range n {
		var c card
		var draft writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: &service{Store: db, Taste: tasted(db, nil)}, tx: tx, ctx: ctx, account: a, kind: "image", provider: store.ProviderRadiance,
				models: models, catalogue: catalogue, prompts: liked, steering: taste.Steering{On: true}, draft: &draft, rng: rng,
				dropSteers: new(bool), learnt: learnt{scores: map[string]float64{}}}
			if err := tx.QueryRowContext(ctx, `SELECT count(*),count(*) FROM dream_cards WHERE account_id=?`, a.ID).Scan(&b.count, &b.kindCount); err != nil {
				return err
			}
			var err error
			if b.mix, err = readMix(ctx, tx, a.ID, "image"); err != nil {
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
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		in.look = draft.look
		c = withInputs(c, in)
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
				VALUES (?,'image',?,?,'done',?,?) RETURNING id`, a.ID, draft.model, string(request), now, now).Scan(&job); err != nil {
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
func spread(briefs []writing, of func(writing) string) map[string]int {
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

// A day's 200 new ideas from a person with many likes spread over their liked subjects, looks,
// compositions, models and LoRAs, and two briefs rarely ask for the same thing.
func TestADaysIdeasVary(t *testing.T) {
	t.Parallel()
	var liked []taste.Liked
	for i := range 40 {
		liked = append(liked, taste.Liked{Prompt: fmt.Sprintf("Liked subject %02d in its own scene", i)})
	}
	briefs, sources := planIdeas(t, liked, 200)
	by := map[string]func(writing) string{
		"basis":    func(w writing) string { return w.basis },
		"aim":      func(w writing) string { return w.aim },
		"medium":   func(w writing) string { return w.look.Medium },
		"framing":  func(w writing) string { return w.look.Framing },
		"lighting": func(w writing) string { return w.look.Lighting },
		"palette":  func(w writing) string { return w.look.Palette },
		"twist":    func(w writing) string { return w.look.Twist },
		"model":    func(w writing) string { return w.model },
		"lora": func(w writing) string {
			if len(w.loras) > 0 {
				return "explore " + strings.Join(w.loras, "+")
			}
			return strings.Join(names(w.offered), "+")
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
	// A near duplicate is a brief asking for the same basis, aim, look, composition and model as
	// one of the 20 before it.
	key := func(w writing) string {
		return strings.Join([]string{w.basis, w.aim, w.look.Medium, w.look.Framing, w.model}, "|")
	}
	var near int
	for i, w := range briefs {
		for _, before := range briefs[max(0, i-20):i] {
			if key(before) == key(w) {
				near++
				break
			}
		}
	}
	t.Logf("near duplicates: %d of %d", near, len(briefs))
	bases := spread(slices.DeleteFunc(slices.Clone(briefs), func(w writing) bool { return w.basis == "" }), func(w writing) string { return w.basis })
	if near > len(briefs)/20 {
		t.Errorf("%d of %d briefs repeat one of the 20 before", near, len(briefs))
	}
	if taste := counts["taste"]; taste > 0 && len(bases) < min(taste, len(liked))*2/3 {
		t.Errorf("%d taste ideas built on only %d of %d liked prompts", taste, len(bases), len(liked))
	}
	// Every base medium comes up, and no part of the look repeats from the last idea that had one.
	media := spread(briefs, by["medium"])
	for _, o := range baseMedia {
		if media[o.value] == 0 {
			t.Errorf("no idea was %q", o.value)
		}
	}
	for _, name := range []string{"medium", "framing", "lighting", "palette", "twist"} {
		last := ""
		for _, w := range briefs {
			value := by[name](w)
			if value != "" && value == last {
				t.Errorf("%s %q came twice in a row", name, value)
			}
			last = cmp.Or(value, last)
		}
	}
	for name, of := range map[string]func(writing) string{"framing": by["framing"], "model": by["model"]} {
		for value, n := range spread(briefs, of) {
			if n > len(briefs)/2 {
				t.Errorf("%s %q takes %d of %d ideas", name, value, n, len(briefs))
			}
		}
	}
}
