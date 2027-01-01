package learnt

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/naming"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func service(t *testing.T) (*Service, accounts.Account) {
	deps, a := tastetest.New(t)
	return New(deps, nil, &naming.Grouper{}, func() {}), a
}

func TestCreationsTeachWithoutOutweighingRatings(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	day := 24 * time.Hour.Milliseconds()
	now := time.Now().UnixMilli()
	add := func(prompt, model, origin, verdict string, at int64, parent *int64) (id int64) {
		t.Helper()
		tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict,parent_id)
				VALUES (?,'image','x',2,3,0,'image/png',?,?,?,?,?,?) RETURNING id`, a.ID, prompt, model, at, origin, verdict, parent).Scan(&id)
		})
		return id
	}
	weights := func() map[string]float64 {
		t.Helper()
		samples, _, err := s.samples(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]float64{}
		for _, item := range samples {
			out[item.prompt] += item.weight
		}
		return out
	}
	reused := add("reused lagoon", "made", "composer", "neutral", now, nil)
	add("lagoon edit", "made", "composer", "neutral", now, &reused)
	add("kept meadow", "made", "chat", "neutral", now-2*day, nil)
	add("kept meadow", "made", "chat", "neutral", now-3*day, nil)
	add("uploaded glade", "made", "upload", "neutral", now-2*day, nil)
	add("dreamt glade", "made", "dream", "neutral", now-2*day, nil)
	// Neither a liked draft's upgrade nor the draft for having one, once it is no longer liked.
	draft := add("a draft", "made", "composer", "neutral", now, nil)
	upgrade := add("an upgrade", "made", "composer", "neutral", now-2*day, &draft)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at,origin,origin_ref)
			VALUES (900,?,'image','made','{}','done',1,1,'dream','draft')`, a.ID)
		if err == nil {
			_, err = tx.ExecContext(ctx, "UPDATE media SET job_id=900 WHERE id=?", upgrade)
		}
		return err
	})
	quick := add("deleted swamp", "made", "composer", "neutral", now, nil)
	old := add("old swamp", "made", "composer", "neutral", now-2*day, nil)
	for _, id := range []int64{quick, old} {
		if _, err := s.Store.Items.DeleteMedia(ctx, a.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	got := weights()
	if want := map[string]float64{"reused lagoon": reusedWeight, "kept meadow": keptWeight, "deleted swamp": discardedWeight}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("creations weighed %v, want %v", got, want)
	}

	// Any number of creations stays within half the ratings' weight.
	add("starred cliff", "rated", "composer", "star", now, nil)
	for i := range 60 {
		add(fmt.Sprintf("another meadow %d", i), "made", "composer", "neutral", now-2*day, nil)
	}
	samples, p, err := s.samples(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	liked, _ := traits(samples, p)
	score := map[string]float64{}
	for _, l := range liked {
		score[l.Name] = l.Score
	}
	if score["made"] <= 0 || score["made"] > score["rated"]/2 {
		t.Errorf("creations should teach less than half of what a star does: %v", score)
	}
	learnt, err := s.Explanation(ctx, a.ID)
	if err != nil || learnt.Samples != 1 || learnt.Creations < 60 {
		t.Errorf("ratings and creations should count apart: %+v %v", learnt, err)
	}
	inspired, err := Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if err != nil || len(inspired) < 2 || inspired[0].Prompt != "starred cliff" || inspired[1].Prompt != "reused lagoon" {
		t.Errorf("Dream should build on ratings first, then creations: %+v %v", inspired[:min(2, len(inspired))], err)
	}
	// What Dream made, however many liked results share its prompt, comes after what they made.
	add("dreamt ridge", "rated", "dream", "star", now, nil)
	add("dreamt ridge", "rated", "dream", "star", now, nil)
	inspired, err = Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if err != nil || inspired[0].Prompt != "starred cliff" || inspired[len(inspired)-1].Prompt != "dreamt ridge" {
		t.Errorf("Dream should build on their own work before its own: %+v %v", inspired, err)
	}

	// A busy day of new ratings keeps older likes beside them, dealt in among the new.
	add("starred harbour", "rated", "composer", "star", now-60*day, nil)
	for i := range profileReading.recent + 40 {
		add(fmt.Sprintf("starred reef %d", i), "rated", "composer", "star", now+1, nil)
	}
	samples, _, err = s.samples(ctx, a.ID)
	if err != nil || len(samples) < profileReading.recent+1 || !slices.ContainsFunc(samples, func(item sample) bool { return item.prompt == "starred harbour" }) {
		t.Errorf("the profile should read an older like beside a busy day's ratings: %d %v", len(samples), err)
	}
	inspired, err = Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if at := slices.IndexFunc(inspired, func(l taste.Liked) bool { return l.Prompt == "starred harbour" }); err != nil || at < 0 || at > olderAfter {
		t.Errorf("Dream should deal an older like in among the new, not after them: %d %v", at, err)
	}

	// Nor does one busy month crowd out the likes of the months before it.
	for i := range 10 {
		add(fmt.Sprintf("starred cove %d", i), "rated", "composer", "star", now-int64(120+30*i)*day, nil)
	}
	for i := range 20 * profileReading.older {
		add(fmt.Sprintf("starred dune %d", i), "rated", "composer", "star", now-60*day, nil)
	}
	samples, _, err = s.samples(ctx, a.ID)
	older := map[string]int{}
	for _, item := range samples {
		if words := strings.Fields(item.prompt); len(words) == 3 {
			older[words[1]]++
		}
	}
	if err != nil || older["cove"] != 10 || older["dune"] < profileReading.older/2 {
		t.Errorf("every month's likes should be read beside a busy one's: %v %v", older, err)
	}

	// What was mostly turned down long ago isn't remembered by its few likes alone.
	add("starred bog", "rated", "composer", "star", now-90*day, nil)
	for range 4 {
		add("a starred bog", "rated", "composer", "hide", now-90*day, nil)
	}
	samples, _, err = s.samples(ctx, a.ID)
	bog := 0.
	for _, item := range samples {
		if strings.Contains(item.prompt, "bog") {
			bog += item.weight
		}
	}
	if err != nil || bog >= 0 {
		t.Errorf("a subject turned down four times of five weighs %v: %v", bog, err)
	}

	// Deleting the account deletes its fresh results without recording them.
	add("last one", "made", "composer", "neutral", time.Now().UnixMilli(), nil)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error { return deleteAccount(ctx, tx, a.ID) })
}

func deleteAccount(ctx context.Context, tx *sql.Tx, account int64) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM accounts WHERE id=?", account)
	return err
}

func TestDeletedDreamDiscardsStillTeach(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	var id int64
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict,hidden)
			VALUES (?,'image','x',1,1,0,'image/png','passed swamp','m',?,'dream','hide',1) RETURNING id`, a.ID, time.Now().UnixMilli()).Scan(&id)
	})
	if _, err := s.Store.Items.RetireMedia(ctx, a.ID, id); err != nil {
		t.Fatal(err)
	}
	samples, _, err := s.samples(ctx, a.ID)
	if err != nil || len(samples) != 1 || samples[0].prompt != "passed swamp" || samples[0].weight != -1 {
		t.Errorf("a deleted discard should still count against its traits: %+v %v", samples, err)
	}
}

func TestNonTeachingVerdictExcludedFromSamples(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	now := time.Now().UnixMilli()
	var id int64
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','local star','m',?,'dream','star') RETURNING id`, a.ID, now).Scan(&id); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,'neutral',?,0)`, id, now)
		return err
	})
	samples, _, err := s.samples(ctx, a.ID)
	if err != nil || len(samples) != 0 {
		t.Fatalf("a non-teaching star should stay out of samples: %+v %v", samples, err)
	}
	// A later gallery star (teaches=1) counts again.
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,'neutral',?,1)`, id, now+1)
		return err
	})
	samples, _, err = s.samples(ctx, a.ID)
	if err != nil || len(samples) != 1 || samples[0].prompt != "local star" {
		t.Fatalf("a later teaching star should enter samples: %+v %v", samples, err)
	}
}

// A like in Dream both stars its result and rates it, and counts once, as a dislike does; a rating without a
// verdict still counts.
func TestADreamLikeCountsOnce(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	now := time.Now().UnixMilli()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		weights := map[int64]float64{}
		for prompt, verdict := range map[string]string{"liked reef": "star", "disliked swamp": "hide", "won a comparison": "neutral"} {
			var id int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',?,'dream',?) RETURNING id`, a.ID, prompt, now, verdict).Scan(&id); err != nil {
				return err
			}
			if verdict != "hide" {
				weights[id] = 1
			}
		}
		_, err := RecordDream(ctx, tx, a.ID, weights)
		return err
	})
	samples, _, err := s.samples(ctx, a.ID)
	got := map[string]float64{}
	for _, item := range samples {
		got[item.prompt] += item.weight
	}
	if err != nil || len(samples) != 3 || got["liked reef"] != 1 || got["disliked swamp"] != -1 || got["won a comparison"] != 1 {
		t.Errorf("each result should count once: %v from %d samples: %v", got, len(samples), err)
	}
}

// Writers hear of a model and a LoRA as disliked only where enough results were judged and few of them liked, never
// for a single discard or for one much used that is liked about as often as not.
func TestLearntDislikesReachWriters(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for _, rated := range []struct {
			model, lora string
			liked, hid  int
		}{{"sharp", "fine", 20, 2}, {"soft", "rough", 2, 8}, {"once", "single", 0, 1}, {"busy", "usual", 20, 22}} {
			for i := range rated.liked + rated.hid {
				verdict := "star"
				if i >= rated.liked {
					verdict = "hide"
				}
				var id int64
				if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
					VALUES (?,'image','x',1,1,0,'image/png','a pier',?,?,'dream',?) RETURNING id`, a.ID, rated.model, time.Now().UnixMilli(), verdict).Scan(&id); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, "INSERT INTO media_loras(account_id,media_id,name) VALUES (?,?,?)", a.ID, id, rated.lora); err != nil {
					return err
				}
			}
		}
		return nil
	})
	steering, err := s.Steering(ctx, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if want := "Liked models: sharp. Liked LoRAs: fine. Disliked models: soft. Disliked LoRAs: rough."; steering.Learnt != want {
		t.Errorf("writers are told %q, want %q", steering.Learnt, want)
	}
	if phrases := steering.Phrases(); len(phrases) != 0 {
		t.Errorf("what was learnt became a rule: %q", phrases)
	}
}
