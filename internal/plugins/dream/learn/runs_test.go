package learn

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/queue"
)

// A run is long enough for its model's load to pay off, and one as long as Dream looks back ends.
func TestARunFollowsItsModelsLoadTime(t *testing.T) {
	for _, c := range []struct {
		kind       string
		load, each time.Duration
		want       int
	}{
		{"image", 0, 0, longestRun},
		{"video", 0, 0, shortestClipRun},
		{"image", 5 * time.Second, 15 * time.Second, shortestRun},
		{"image", 20 * time.Second, 20 * time.Second, 3},
		{"image", 3 * time.Minute, 5 * time.Second, longestRun},
		{"video", 60 * time.Second, 45 * time.Second, 4},
	} {
		if got := RunLength(c.kind, c.load, c.each); got != c.want {
			t.Errorf("%s loading in %v at %v each: a run of %d, want %d", c.kind, c.load, c.each, got, c.want)
		}
	}
	if !(Run{Kind: "image", Length: 6, Whole: 5}).Continues("image") || (Run{Kind: "image", Length: runLimit, Whole: 5}).Continues("image") {
		t.Error("a run continues until it is whole, or as long as Dream looks back")
	}
}

// A run counts only cards in a row on its own model, so a change of model starts another.
func TestARunIsOnOneModel(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	for _, model := range []string{"a", "a", "b", "a", "a", "a"} {
		job := g.Add("jobs", map[string]any{"kind": "image", "model": model, "provider": "radiance", "request": "{}", "status": "done", "created_at": 1, "updated_at": 1})
		g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("image", "taste", "ready", nil), job)
	}
	s := New(&core.Service{Store: g.DB, Queue: &queue.Queue{}})
	g.Read(func(ctx context.Context, tx *sql.Tx) error {
		r, err := s.ReadRun(ctx, tx, g.A.ID)
		if r.Kind != "image" || r.model != "a" || r.Length != 3 {
			t.Errorf("the run should be the three latest cards on one model: %+v", r)
		}
		return err
	})
}
