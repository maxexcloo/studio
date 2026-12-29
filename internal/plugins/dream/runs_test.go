package dream

import (
	"context"
	"database/sql"
	"math"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
)

func TestDreamRunsKindsAndModelsWhileHoldingDailyShares(t *testing.T) {
	t.Parallel()
	limit := map[string]int{"image": 96, "video": 12}
	used := map[string]int{}
	share := func(kind string) float64 { return float64(used[kind]) / float64(limit[kind]) }
	whole := map[string]int{"image": runLength("image", 0, 0), "video": runLength("video", 0, 0)}
	var r run
	switches := 0
	for range limit["image"] + limit["video"] {
		var open []string
		for _, kind := range []string{"image", "video"} {
			if used[kind] < limit[kind] {
				open = append(open, kind)
			}
		}
		kind := ordered(open, share, r, func(string) bool { return true })[0]
		if kind == r.kind {
			r.length++
		} else {
			switches += min(r.length, 1)
			r = run{kind: kind, length: 1, whole: whole[kind]}
		}
		used[kind]++
		// Neither kind gets further ahead of the other's share than one of its runs.
		if gap := math.Abs(share("image") - share("video")); gap > float64(whole["video"])/float64(limit["video"])+1e-9 {
			t.Fatalf("shares drifted %.2f apart at %v", gap, used)
		}
	}
	if used["image"] != limit["image"] || used["video"] != limit["video"] {
		t.Fatalf("the day should make each kind's limit: %v", used)
	}
	// One switch into and out of each clip's run, where alternating would switch around every clip.
	if most := 2 * limit["video"] / whole["video"]; switches > most {
		t.Fatalf("%d switches over %d cards, want at most %d", switches, limit["image"]+limit["video"], most)
	}

	if got := (mix{keep: "b", last: "b"}).model([]string{"a", "b"}, nil, seeded()); got != "b" {
		t.Fatalf("an unfinished run should keep its model: %s", got)
	}
}

// A run is long enough for its model's load to pay off, and one as long as Dream looks back ends.
func TestARunFollowsItsModelsLoadTime(t *testing.T) {
	for _, c := range []struct {
		kind       string
		load, each time.Duration
		want       int
	}{
		{"image", 0, 0, 8},
		{"video", 0, 0, shortestClipRun},
		{"image", 5 * time.Second, 15 * time.Second, shortestRun},
		{"image", 60 * time.Second, 20 * time.Second, 9},
		{"image", 3 * time.Minute, 5 * time.Second, longestRun},
		{"video", 60 * time.Second, 45 * time.Second, 4},
	} {
		if got := runLength(c.kind, c.load, c.each); got != c.want {
			t.Errorf("%s loading in %v at %v each: a run of %d, want %d", c.kind, c.load, c.each, got, c.want)
		}
	}
	if !(run{kind: "image", length: 6, whole: 5}).continues("image") || (run{kind: "image", length: runLimit, whole: 5}).continues("image") {
		t.Error("a run continues until it is whole, or as long as Dream looks back")
	}
}

// A run counts only cards in a row on its own model, so a change of model starts another.
func TestARunIsOnOneModel(t *testing.T) {
	t.Parallel()
	g := newShelf(t)
	for _, model := range []string{"a", "a", "b", "a", "a", "a"} {
		job := g.add("jobs", map[string]any{"kind": "image", "model": model, "provider": "radiance", "request": "{}", "status": "done", "created_at": 1, "updated_at": 1})
		g.exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.card("image", "taste", "ready", nil), job)
	}
	s := &service{Store: g.db, Queue: &queue.Queue{}}
	g.read(func(ctx context.Context, tx *sql.Tx) error {
		r, err := s.readRun(ctx, tx, g.a.ID)
		if r.kind != "image" || r.model != "a" || r.length != 3 {
			t.Errorf("the run should be the three latest cards on one model: %+v", r)
		}
		return err
	})
}

// While nobody is here, Dream writes a run of a kind before making it, stops writing after
// writePhaseLimit or once the writer fails, and starts the next run once the last is made.
func TestDreamWritesARunBeforeMakingIt(t *testing.T) {
	const imageRun, videoRun = 8, 2
	s := &service{}
	now := time.Now()
	for written := range imageRun {
		if !s.writesRun(1, "image", written, imageRun, now) {
			t.Fatalf("Dream stopped writing at %d of a run of %d", written, imageRun)
		}
	}
	if s.writesRun(1, "image", imageRun, imageRun, now) {
		t.Fatal("Dream should make a written run before writing more")
	}
	if s.writesRun(1, "image", 3, imageRun, now) {
		t.Fatal("Dream should make the whole run before writing the next")
	}
	if !s.writesRun(1, "image", 0, imageRun, now) {
		t.Fatal("Dream should write the next run once the last is made")
	}
	if s.writesRun(1, "image", 2, imageRun, now.Add(writePhaseLimit)) {
		t.Fatal("a slow writer should leave Dream making what it wrote")
	}
	if !s.writesRun(1, "video", 0, videoRun, now) {
		t.Fatal("another kind starts its own run")
	}
	s.endPhase(1)
	if s.writesRun(1, "video", 1, videoRun, now) {
		t.Fatal("a failed writer should leave Dream making what it wrote")
	}
	if !s.writesRun(2, "image", 0, 3, now) || s.writesRun(2, "image", 3, 3, now) {
		t.Fatal("a run is as long as today's allowance leaves")
	}
}

// The Away line counts what Dream made since people's work last changed.
func TestSessionMixCountsDreamsSinceSomeoneWasHere(t *testing.T) {
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin) VALUES
			(?1,'image','a',1,1,0,'image/png','x','m',5,'dream'),(?1,'image','b',1,1,0,'image/png','x','m',20,'dream'),
			(?1,'image','c',1,1,0,'image/png','x','m',30,'dream'),(?1,'video','d',1,1,1,'video/mp4','x','m',40,'dream'),
			(?1,'image','e',1,1,0,'image/png','x','m',50,'composer')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	for since, want := range map[int64]string{10: "2 images · 1 video", 35: "1 video", 60: ""} {
		if got, err := s.sessionMix(ctx, a.ID, since); err != nil || got != want {
			t.Errorf("since %d: %q, %v; want %q", since, got, err, want)
		}
	}
}
