package dream

import (
	"bytes"
	"database/sql"
	"io/fs"
	"log/slog"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestScreenSkipsNearlyIdenticalComparisons(t *testing.T) {
	ctx := t.Context()
	db, a := screenStore(t)
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	// Twenty comparisons that showed a preference, their sides between 0.50 and 0.88 alike.
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range screenSamples {
			card := comparisonCard(t, tx, a.ID, "decided", `{}`, int64(i+1)*60000, nil)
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
		alike = comparisonCard(t, tx, a.ID, "ready", `{}`, 0, [][]float32{angled(0), angled(.01)})
		distinct = comparisonCard(t, tx, a.ID, "ready", `{}`, 0, [][]float32{angled(0), angled(1)})
		waiting = comparisonCard(t, tx, a.ID, "ready", `{}`, 0, [][]float32{angled(0), nil})
		return otherModel(tx, alike)
	})
	if err != nil {
		t.Fatal(err)
	}
	proposals := newScheduler()
	s := &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }},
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
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) { out, err = axisScores(ctx, tx, a.ID); return err }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := scores(); got["model:b"] != 0 {
		t.Errorf("a comparison the screen passed should teach nothing: %v", got)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		own := comparisonCard(t, tx, a.ID, "ready", `{}`, 0, [][]float32{angled(0), angled(.01)})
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

// screenStore is a Dream store with Taste's tables, which a verdict reads.
func screenStore(t *testing.T) (*store.Store, store.Account) {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	dreams, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", dreams); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	return db, a
}
