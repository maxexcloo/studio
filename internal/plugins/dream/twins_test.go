package dream

import (
	"database/sql"
	"encoding/json"
	"math"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestDreamHoldsBackNearTwins(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	proposals := newScheduler()
	s := &service{Services: plugin.Services{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil }},
		scheduler: newScheduler(), proposals: &proposals}
	// single is a ready single-image card of a source, its picture at an angle.
	single := func(tx *sql.Tx, source string, vector []float32) int64 {
		card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{vector})
		if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source=?,created_at=? WHERE id=?", source, time.Now().UnixMilli(), card); err != nil {
			t.Fatal(err)
		}
		return card
	}
	write := func(run func(tx *sql.Tx) error) {
		t.Helper()
		if err := db.Write(ctx, run); err != nil {
			t.Fatal(err)
		}
	}
	status := func(id int64) (out string) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRow("SELECT status||' '||pass_reason||' '||decided_by FROM dream_cards WHERE id=?", id).Scan(&out)
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	hold := func() {
		t.Helper()
		if err := s.holdTwins(ctx, a.ID); err != nil {
			t.Fatal(err)
		}
	}
	const ready, held = "ready  you", "decided similar dream"

	// Without enough comparisons to measure by, nothing is held back.
	var early [2]int64
	write(func(tx *sql.Tx) error {
		early = [2]int64{single(tx, "explore", angled(3)), single(tx, "explore", angled(3))}
		return nil
	})
	hold()
	if status(early[1]) != ready {
		t.Errorf("an account with nothing to measure by should hold nothing back: %s", status(early[1]))
	}

	// Twenty comparisons that showed a preference, their sides between 0.50 and 0.88 alike, so a picture
	// 0.80 like another is a different one.
	var first, twin, distinct, waiting, late int64
	others := map[string]int64{}
	write(func(tx *sql.Tx) error {
		for i := range screenSamples {
			card := comparisonCard(t, tx, a.ID, "decided", "", int64(i+1)*60000, nil)
			for j, choice := range []string{"keep", "pass"} {
				media := mediaRow(t, tx, a.ID, angled(float64(j)*math.Acos(.5+float64(i)*.02)))
				if _, err := tx.Exec("INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
					return err
				}
			}
		}
		first, distinct = single(tx, "explore", angled(0)), single(tx, "explore", angled(math.Acos(.8)))
		waiting = single(tx, "explore", nil)
		twin = single(tx, "taste", angled(.01))
		// Work meant to look like something is neither held back nor compared with.
		for _, source := range []string{"project", "series", "change", "steer", "revisit"} {
			others[source] = single(tx, source, angled(.01))
			single(tx, source, angled(2))
		}
		late = single(tx, "explore", angled(2))
		return nil
	})
	hold()
	if got := status(twin); got != held {
		t.Errorf("a near-twin should be passed as Too Similar: %s", got)
	}
	for name, id := range map[string]int64{"first": first, "distinct": distinct, "without a vector": waiting, "like a project's": late,
		"project": others["project"], "series": others["series"], "change": others["change"], "steer": others["steer"], "revisit": others["revisit"]} {
		if got := status(id); got != ready {
			t.Errorf("the picture %s should be shown: %s", name, got)
		}
	}
	write(func(tx *sql.Tx) error {
		var hides int
		if err := tx.QueryRow("SELECT count(*) FROM media WHERE verdict='hide'").Scan(&hides); err != nil || hides != 0 {
			t.Errorf("holding a picture back should dislike nothing: %d %v", hides, err)
		}
		return nil
	})

	// It waits in Discards with its reason, and Undo brings it back for good.
	w := httptest.NewRecorder()
	plugin.Handle(s.past).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/past?choice=discarded", nil), a)
	if page := decoded[struct{ Results []pastResult }](t, w); len(page.Results) != screenSamples+1 || page.Results[0].Reason != "similar" || !page.Results[0].Hidden || page.Results[1].Reason != "" {
		t.Errorf("Discards should hold the near-twin and say why: %s", w.Body)
	}
	r := httptest.NewRequestWithContext(ctx, "DELETE", "/", nil)
	r.SetPathValue("id", strconv.FormatInt(twin, 10))
	s.Context = ctx
	w = httptest.NewRecorder()
	plugin.Handle(s.undo).Serve(w, r, a)
	// Studio restarting forgets what it has measured.
	s.unique = screenedCards{}
	hold()
	if got := status(twin); w.Code != 204 || got != ready {
		t.Errorf("a near-twin brought back should stay: %d %s %s", w.Code, w.Body, got)
	}
}

func decoded[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%v: %s", err, w.Body)
	}
	return out
}
