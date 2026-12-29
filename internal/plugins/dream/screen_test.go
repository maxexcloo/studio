package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"math"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	plugintaste "github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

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
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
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
	s := &service{Store: db, Core: tasted(db, nil)}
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
	s := &service{Store: db, Core: tasted(db, nil)}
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
		scores, err = axisScores(ctx, tx, a.ID, domains.NoCompare{}, 0)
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
func tasted(db *store.Store, client *radiance.Client) *domains.Core {
	if client == nil {
		client = radiance.New("", "")
	}
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Store: db, Radiance: client, Models: config.Models{Embedding: "e"}, Enabled: func(string) bool { return false }}, nil)
	if err != nil {
		panic(err)
	}
	return domains.New(tastes.Offers)
}
