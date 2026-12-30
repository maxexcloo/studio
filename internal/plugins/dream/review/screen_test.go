package review

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	plugintaste "github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
)

func TestVerdictFollowsDreamTasteArea(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	hidden := func(areas string) (n int) {
		err := db.Write(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_profiles VALUES (?,?)", a.ID, `{"areas":`+areas+`}`); err != nil {
				return err
			}
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0), dreamtest.Angled(1)})
			if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "dislike"}); err != nil {
				return err
			}
			return tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_members d JOIN media m ON m.id=d.media_id
				WHERE d.card_id=? AND m.verdict='hide'`, card).Scan(&n)
		})
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	if got := hidden(`["dream"]`); got != 2 {
		t.Errorf("a pass should hide both results while Dream's taste is on: %d", got)
	}
	if got := hidden(`["chats"]`); got != 0 {
		t.Errorf("a pass should leave results unrated while Dream's taste is off: %d", got)
	}
}

func TestDreamAcceptsTeachNothing(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO taste_profiles VALUES (?,?)", a.ID, `{"areas":["dream"]}`); err != nil {
			return err
		}
		for _, vote := range []struct{ prompt, action string }{{"A lighthouse at dusk", "like"}, {"A harbour at noon", "keep"}} {
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0)})
			if _, err := tx.ExecContext(ctx, "UPDATE media SET prompt=? WHERE id IN (SELECT m.id FROM media m JOIN dream_jobs d ON d.job_id=m.job_id WHERE d.card_id=?)", vote.prompt, card); err != nil {
				return err
			}
			if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: vote.action}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	liked, err := learnt.Inspiration(ctx, db, plugintaste.Facts{}, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if len(liked) != 1 || liked[0].Prompt != "A lighthouse at dusk" {
		t.Errorf("only the liked result should teach Taste, not the accepted one: %+v", liked)
	}
	w := httptest.NewRecorder()
	plugin.Handle(s.deck.LikeRates).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/", nil), a)
	var rates struct{ Profiles []wire.LikeRate }
	if err := json.Unmarshal(w.Body.Bytes(), &rates); err != nil {
		t.Fatal(err)
	}
	if len(rates.Profiles) != 1 || rates.Profiles[0] != (wire.LikeRate{Name: "a", ModelName: "A", Liked: 1, Decided: 1}) {
		t.Errorf("the like should count in the model's rate and the accept for neither: %+v", rates.Profiles)
	}
	// A comparison's accepted side neither gains nor loses; its liked side gains.
	var scores map[string]float64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for _, choices := range [][2]string{{"keep", "keep"}, {"keep", "like"}} {
			card := dreamtest.ComparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{dreamtest.Angled(0), dreamtest.Angled(1)})
			if err := dreamtest.OtherModel(tx, card); err != nil {
				return err
			}
			ids, err := resultIDs(ctx, tx, card, a.ID)
			if err != nil {
				return err
			}
			if _, err := s.Decide(ctx, tx, a.ID, card, wire.Feedback{Action: "members", Members: map[int64]string{ids[0]: choices[0], ids[1]: choices[1]}}); err != nil {
				return err
			}
		}
		scores, err = learn.AxisScores(ctx, tx, a.ID, domains.NoCompare{}, 0)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if scores["model:a"] != 0 || scores["model:b"] <= 0 {
		t.Errorf("only the liked side's model should gain: %v", scores)
	}
}
