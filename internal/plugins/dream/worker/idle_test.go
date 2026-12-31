package worker

import (
	"cmp"
	"database/sql"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// While every job Dream has started still waits for people, it says so and when it may go on, though a card
// counts as generating; it is busy once one runs or the wait is over.
func TestDreamSaysItsQueuedCardsWaitForPeople(t *testing.T) {
	t.Parallel()
	const quiet = 10 * time.Minute
	for name, c := range map[string]struct {
		job     string
		ago     time.Duration
		before  string
		message string
		status  string
	}{
		"queued behind people":  {"queued", 0, "", queue.WaitingForIdle, core.Waiting},
		"running":               {"running", 0, queue.WaitingForIdle, "", core.Learning},
		"queued with none here": {"queued", time.Hour, queue.WaitingForIdle, "", core.Learning},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, a := dreamtest.ScreenStore(t)
			if err := library.Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			g := dreamtest.Shelf{T: t, DB: db, A: a}
			status := core.Learning
			if c.before != "" {
				status = core.Waiting
			}
			g.Exec(`INSERT INTO dream_accounts(account_id,paused,status,error,settings) VALUES (?,0,?,?,'{"mixComparisons":0}')`, a.ID, status, c.before)
			worked := time.Now().Add(-c.ago).UnixMilli()
			g.Add("jobs", map[string]any{"kind": "image", "provider": "radiance", "model": radiancefake.ImageModel, "request": "{}", "status": "done", "origin": "composer", "created_at": worked, "updated_at": worked})
			// One more written ahead, so the step has nothing else to do.
			g.Card("image", "explore", "pending", nil)
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			client := radiance.New(upstream.URL, "fixture")
			q := queue.New(ctx, db, nil, nil, nil)
			q.SetQuiet(quiet)
			s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Publish: func(int64, string, any) error { return nil },
				Queue: q, Enabled: func(string) bool { return false }, ImageLimit: 10, IdleMinutes: int(quiet / time.Minute),
				ReadModels: dreaming(radiancefake.ImageModel), Scheduler: core.NewScheduler()})
			// A card is generating for each GPU, so Dream can start nothing more.
			for range s.Slots(ctx) {
				job := g.Add("jobs", map[string]any{"kind": "image", "provider": "radiance", "model": radiancefake.ImageModel, "request": "{}", "status": c.job, "origin": "dream", "created_at": 1, "updated_at": 1})
				g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("image", "explore", "generating", nil), job)
			}
			if err := s.step(ctx, a.ID); err != nil {
				t.Fatal(err)
			}
			var message string
			var resumes int64
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRow("SELECT status,error,resumes_at FROM dream_accounts WHERE account_id=?", a.ID).Scan(&status, &message, &resumes)
			}); err != nil {
				t.Fatal(err)
			}
			if status != c.status || message != c.message {
				t.Errorf("Dream says %s, %q", status, message)
			}
			if want := worked + quiet.Milliseconds(); c.message != "" && resumes != want {
				t.Errorf("it says it may go on at %d, want %d", resumes, want)
			}
		})
	}
}

// The kind furthest behind its daily limit goes first, though the other's card was picked earlier; where nothing
// can be written of it, the other goes on.
func TestTheKindFurthestBehindGoesFirst(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		written, rests bool
		unseen         int
		why            string
	}{
		"both written":           {written: true},
		"only the image written": {why: "Dream's idea writer wrote no usable idea: no text model can write now"},
		"the videos wait unseen": {written: true, unseen: 1, why: waitsUnseen},
		"the image's rests":      {rests: true, why: "Dream's idea writer wrote no usable idea: no text model can write now"},
	} {
		t.Run(name, func(t *testing.T) { t.Parallel(); furthestBehind(t, c.written, c.rests, c.unseen, c.why) })
	}
}

func furthestBehind(t *testing.T, written, rests bool, unseen int, why string) {
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	g := dreamtest.Shelf{T: t, DB: db, A: a}
	g.Exec(`INSERT INTO dream_accounts(account_id,paused,status,error,settings) VALUES (?,0,'learning','','{"mixComparisons":0,"pauseAfterUnseenVideos":1}')`, a.ID)
	now := time.Now().UnixMilli()
	for range 4 {
		job := g.Add("jobs", map[string]any{"kind": "image", "provider": "radiance", "model": "gone", "request": "{}", "status": "done", "origin": "dream", "created_at": now, "updated_at": now})
		g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("image", "explore", "decided", nil), job)
	}
	image := g.Card("image", "explore", "pending", map[string]any{"prompt": "a gum tree"})
	want := image
	if written {
		video := g.Card("video", "explore", "pending", map[string]any{"prompt": "a gum tree sways"})
		if unseen == 0 {
			want = video
		}
	}
	if rests {
		want = 0
		for range restAfter {
			job := g.Add("jobs", map[string]any{"kind": "image", "provider": "radiance", "model": radiancefake.ImageModel, "request": "{}", "status": "failed", "origin": "dream", "created_at": now, "updated_at": now})
			g.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", g.Card("image", "explore", "withdrawn", nil), job)
		}
	}
	for range unseen {
		g.Card("video", "explore", "ready", nil)
	}
	// The account's queue is paused, so Dream's job stays queued.
	if err := db.Jobs.SetQueuePaused(ctx, a.ID, true); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	client := radiance.New(upstream.URL, "fixture")
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, events.New(), provider.Radiance(db, nil, client, 20*time.Millisecond)), Enabled: func(string) bool { return false }, ImageLimit: 100, VideoLimit: 100, UnseenLimit: 100,
		ReadModels: dreaming(radiancefake.ImageModel, radiancefake.VideoModel), Scheduler: core.NewScheduler()})
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var started int64
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT coalesce(max(id),0) FROM dream_cards WHERE status='generating'").Scan(&started)
	}); err != nil || started != want {
		t.Fatalf("card %d started, %v; want %d", started, err, want)
	}
	// The writer is asked again soon, though the image's model rests for hours.
	if _, at, ready := s.Ready(nil); rests && (ready || at.IsZero() || time.Until(at) > writerRetry) {
		t.Errorf("Dream looks again at %v, now %v; want within %v", at, ready, writerRetry)
	}
	if got, _ := s.passed.Load(kindOf{a.ID, "video"}); cmp.Or(got, any("")) != any(why) {
		t.Errorf("Dream went on without a video as %v, want %q", got, why)
	}
}

// Once no kind has anything to make, Dream says why: what waits to be judged goes before a
// comparison too large for what today allows.
func TestDreamSaysWhyNoKindHasAnythingToMake(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		kinds   []string
		message string
	}{
		"a comparison is too large": {kinds: []string{"image"}, message: "Daily Limit Reached"},
		"a video waits unseen too":  {kinds: []string{"image", "video"}, message: "Waiting on 1 Video to Judge"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, a := dreamtest.ScreenStore(t)
			if err := library.Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			g := dreamtest.Shelf{T: t, DB: db, A: a}
			g.Exec(`INSERT INTO dream_accounts(account_id,paused,status,error,settings) VALUES (?,0,'learning','','{"mixComparisons":100,"pauseAfterUnseenVideos":1}')`, a.ID)
			videos := 0
			if slices.Contains(c.kinds, "video") {
				g.Card("video", "explore", "ready", nil)
				videos = 4
			}
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			client := radiance.New(upstream.URL, "fixture")
			s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Publish: func(int64, string, any) error { return nil },
				Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 1, VideoLimit: videos, UnseenLimit: 100,
				ReadModels: dreaming(radiancefake.ImageModel, radiancefake.VideoModel), Scheduler: core.NewScheduler()})
			if err := s.step(ctx, a.ID); err != nil {
				t.Fatal(err)
			}
			var message string
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRow("SELECT error FROM dream_accounts").Scan(&message)
			}); err != nil || message != c.message {
				t.Fatalf("Dream says %q, %v; want %q", message, err, c.message)
			}
			for _, kind := range c.kinds {
				if _, passed := s.passed.Load(kindOf{a.ID, kind}); !passed {
					t.Errorf("Dream never tried the %s", kind)
				}
			}
		})
	}
}
