package dream

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"log/slog"
	"math"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	plugintaste "github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestScreenSkipsNearlyIdenticalComparisons(t *testing.T) {
	// Not parallel: it swaps the process's logger to read what was logged.
	ctx := t.Context()
	db, a := screenStore(t)
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	// Twenty comparisons that showed a preference, their sides between 0.50 and 0.88 alike.
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range screenSamples {
			card := comparisonCard(t, tx, a.ID, "decided", "", int64(i+1)*60000, nil)
			for j, choice := range []string{"keep", "pass"} {
				media := mediaRow(t, tx, a.ID, angled(float64(j)*math.Acos(.5+float64(i)*.02)))
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var alike, distinct, waiting int64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		alike = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(.01)})
		distinct = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
		waiting = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), nil})
		return otherModel(tx, alike)
	})
	if err != nil {
		t.Fatal(err)
	}
	proposals := newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil },
		scheduler: newScheduler(), proposals: &proposals}
	if err := s.screen(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	status := func(id int64) (out string) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT status||' '||pass_reason FROM dream_cards WHERE id=?", id).Scan(&out)
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := status(alike); got != "decided similar" {
		t.Errorf("nearly identical sides should be passed as Too Similar: %s", got)
	}
	if got := status(distinct) + "," + status(waiting); got != "ready ,ready " {
		t.Errorf("distinct sides and sides without vectors should be shown: %s", got)
	}
	scores := func() (out map[string]float64) {
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) { out, err = axisScores(ctx, tx, a.ID, nil); return err }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := scores(); got["model:b"] != 0 {
		t.Errorf("a comparison the screen passed should teach nothing: %v", got)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		own := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(.01)})
		if err := otherModel(tx, own); err != nil {
			return err
		}
		_, err := s.decide(ctx, tx, a.ID, own, feedback{Action: "dislike", Reason: "similar"})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := scores(); got["model:b"] >= 0 {
		t.Errorf("your own Too Similar should still count: %v", got)
	}
	if !strings.Contains(logs.String(), "threshold=0.8") || !strings.Contains(logs.String(), "samples=20") {
		t.Errorf("the threshold and its samples should be logged: %s", logs.String())
	}
}

// otherModel makes a card's last side come from model b.
func otherModel(tx *sql.Tx, card int64) error {
	_, err := tx.Exec("UPDATE jobs SET model='b' WHERE id=(SELECT max(job_id) FROM dream_jobs WHERE card_id=?)", card)
	return err
}

// angled is a unit vector at an angle from the first axis, so two of them are cos(difference) alike.
func angled(angle float64) []float32 {
	return []float32{float32(math.Cos(angle)), float32(math.Sin(angle))}
}

// newScreenStore is a Dream store with Taste's tables, which a verdict reads.
var newScreenStore = templateStore(func(ctx context.Context, db *store.Store) error {
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		return err
	}
	if err := db.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		return err
	}
	dreams, _ := fs.Sub(schema, "migrations")
	return db.MigratePlugin(ctx, "dream", dreams)
})

func screenStore(t *testing.T) (*store.Store, store.Account) {
	t.Helper()
	db := newScreenStore(t)
	a, err := db.SignIn(t.Context(), "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a
}

func TestVerdictFollowsDreamTasteArea(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	hidden := func(areas string) (n int) {
		err := db.Write(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_profiles VALUES (?,?)", a.ID, `{"areas":`+areas+`}`); err != nil {
				return err
			}
			card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
			if _, err := s.decide(ctx, tx, a.ID, card, feedback{Action: "dislike"}); err != nil {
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
	db, a := screenStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO taste_profiles VALUES (?,?)", a.ID, `{"areas":["dream"]}`); err != nil {
			return err
		}
		for _, vote := range []struct{ prompt, action string }{{"A lighthouse at dusk", "like"}, {"A harbour at noon", "keep"}} {
			card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0)})
			if _, err := tx.ExecContext(ctx, "UPDATE media SET prompt=? WHERE id IN (SELECT m.id FROM media m JOIN dream_jobs d ON d.job_id=m.job_id WHERE d.card_id=?)", vote.prompt, card); err != nil {
				return err
			}
			if _, err := s.decide(ctx, tx, a.ID, card, feedback{Action: vote.action}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	liked, err := taste.Inspiration(ctx, db, plugintaste.Facts{}, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	if len(liked) != 1 || liked[0].Prompt != "A lighthouse at dusk" {
		t.Errorf("only the liked result should teach Taste, not the accepted one: %+v", liked)
	}
	w := httptest.NewRecorder()
	plugin.Handle(s.likeRates).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/", nil), a)
	var rates struct{ Profiles []likeRate }
	if err := json.Unmarshal(w.Body.Bytes(), &rates); err != nil {
		t.Fatal(err)
	}
	if len(rates.Profiles) != 1 || rates.Profiles[0] != (likeRate{Name: "a", ModelName: "A", Liked: 1, Decided: 1}) {
		t.Errorf("the like should count in the model's rate and the accept for neither: %+v", rates.Profiles)
	}
	// A comparison's accepted side neither gains nor loses; its liked side gains.
	var scores map[string]float64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for _, choices := range [][2]string{{"keep", "keep"}, {"keep", "like"}} {
			card := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{angled(0), angled(1)})
			if err := otherModel(tx, card); err != nil {
				return err
			}
			ids, err := resultIDs(ctx, tx, card, a.ID)
			if err != nil {
				return err
			}
			if _, err := s.decide(ctx, tx, a.ID, card, feedback{Action: "members", Members: map[int64]string{ids[0]: choices[0], ids[1]: choices[1]}}); err != nil {
				return err
			}
		}
		scores, err = axisScores(ctx, tx, a.ID, nil)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if scores["model:a"] != 0 || scores["model:b"] <= 0 {
		t.Errorf("only the liked side's model should gain: %v", scores)
	}
}

// tasted is the Taste plugin's slot over db, for a service a test builds, reading models from
// client, or from no Radiance when nil.
func tasted(db *store.Store, client *radiance.Client) *plugin.Taste {
	if client == nil {
		client = radiance.New("", "")
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: db, Radiance: client, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		panic(err)
	}
	return tastes.Taste
}
