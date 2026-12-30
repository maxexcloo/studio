package worker

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// dreaming is a Library that lets Dream use only these models.
func dreaming(ids ...string) func(context.Context) ([]models.DreamModel, error) {
	return func(context.Context) (out []models.DreamModel, err error) {
		for _, id := range ids {
			out = append(out, models.DreamModel{ID: id, On: new(true)})
		}
		return out, nil
	}
}

func TestFailedCardDoesNotHaltAccount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings)
			VALUES (?,0,'exploring','{"pauseAfterUnseenImages":1,"pauseAfterUnseenVideos":1,"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
			VALUES (?,'single','image','ready','fixture','fixture',0),(?,'single','image','generating','fixture','fixture',0)`, a.ID, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,error,created_at,updated_at)
			VALUES (1,?,'image','fixture','{}','failed','Radiance returned HTTP 400: boom',0,?)`, a.ID, time.Now().UnixMilli()); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) SELECT id,1 FROM dream_cards WHERE status='generating'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false },
		ImageLimit: 10, UnseenLimit: 1000, ReadModels: dreaming("fixture"), Scheduler: core.NewScheduler()})
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var card, account string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT status FROM dream_cards WHERE id=2").Scan(&card); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT status FROM dream_accounts WHERE account_id=?", a.ID).Scan(&account)
	}); err != nil {
		t.Fatal(err)
	}
	if card != "failed" || account == "failed" {
		t.Errorf("card %q, account %q; want a failed card and a running account", card, account)
	}
}

func TestCardWithAnyResultIsReadyButAComparisonNeedsBothSides(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,members,kind,status,prompt,reason,created_at,source)
			VALUES (1,?1,'set',2,'image','generating','reef','x',0,'explore'),(2,?1,'pair',2,'image','generating','reef','x',0,'comparison'),
			(3,?1,'single',1,'image','generating','reef','x',0,'explore'),(4,?1,'pair',2,'image','generating','reef','x',0,'comparison')`, a.ID); err != nil {
			return err
		}
		for job, card := range map[int]int{1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 7: 4, 9: 4} {
			status, message := "done", ""
			if job%2 == 0 || job == 5 {
				status, message = "failed", "Radiance returned HTTP 400: refused"
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,error,created_at,updated_at)
				VALUES (?,?,'image','fixture','{}',?,?,0,0)`, job, a.ID, status, message); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
				return err
			}
		}
		// A side the cloud refused ran on a local model instead.
		_, err := tx.ExecContext(ctx, "UPDATE jobs SET fallback='Switched to Fixture after a refusal' WHERE id=9")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }})
	if err := s.reconcile(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var statuses []string
	var counts wire.DeckCounts
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT status FROM dream_cards ORDER BY id")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var status string
			if err := rows.Scan(&status); err != nil {
				return err
			}
			statuses = append(statuses, status)
		}
		counts, err = s.deck.Deck(ctx, tx, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(statuses, []string{"ready", "failed", "failed", "withdrawn"}) || counts.Image.Failed != 2 {
		t.Fatalf("a set with a result is ready, a one-sided comparison fails and one whose side changed model is withdrawn: %v, %+v", statuses, counts)
	}
}

func TestIdleDreamDoesNotReadStore(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	var counts testsqlite.Counts
	db, err := testsqlite.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"), &counts)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	defer db.Close()
	defer cancel()
	// Dream's foreign key and migrations build on Taste's tables.
	err = db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "CREATE TABLE taste_ratings(id INTEGER PRIMARY KEY); CREATE TABLE taste_profiles(account_id INTEGER PRIMARY KEY,value TEXT)")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = db.MigratePlugin(ctx, "dream", migrations.Files); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings)
			VALUES (?,0,'exploring','{"pauseAfterUnseenImages":3,"pauseAfterUnseenVideos":3,"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		for range 3 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
				VALUES (?,'single','image','ready','fixture','fixture',0)`, a.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false },
		ImageLimit: 10, UnseenLimit: 1000, ReadModels: dreaming("fixture"), Scheduler: core.NewScheduler()})
	settled := make(chan error, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		s.Run(ctx, s.startup, func(ctx context.Context, id int64) error {
			err := s.step(ctx, id)
			select {
			case settled <- err:
			case <-ctx.Done():
			}
			return err
		})
	}()
	defer func() { cancel(); <-finished }()
	select {
	case err := <-settled:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Dream did not process the active account on startup")
	}
	reads, writes := counts.Queries.Load(), counts.Execs.Load()
	timer := time.NewTimer(2300 * time.Millisecond)
	defer timer.Stop()
	<-timer.C
	if got := counts.Queries.Load() - reads; got != 0 {
		t.Errorf("Dream performed %d queries while idle", got)
	}
	if got := counts.Execs.Load() - writes; got != 0 {
		t.Errorf("Dream executed %d statements while idle", got)
	}
}

func TestDreamResumesWhenAConfiguredModelReturns(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'failed','No Model for Dream','{"mixComparisons":0}')`, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10, ReadModels: dreaming("missing"), Scheduler: core.NewScheduler()})
	status := func() string {
		var status string
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT status FROM dream_accounts WHERE account_id=?", a.ID).Scan(&status)
		}); err != nil {
			t.Fatal(err)
		}
		return status
	}
	if err := s.step(ctx, a.ID); !errors.Is(err, core.ErrRetry) || status() != core.Offline {
		t.Fatalf("step %v, status %q; want a retry while offline", err, status())
	}
	s.ReadModels = dreaming(radiancefake.ImageModel)
	// Past the model check, Dream goes on to Taste, which this store lacks.
	if err := s.step(ctx, a.ID); errors.Is(err, core.ErrRetry) {
		t.Fatalf("Dream should resume once a configured model is offered: %v", err)
	}
	s.ReadModels = nil
	if err := s.step(ctx, a.ID); !errors.Is(err, core.ErrRetry) {
		t.Fatalf("Dream should leave out a model no Library record names: %v", err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models',?,'Image','','{"kind":"image"}',0,1)`, radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.step(ctx, a.ID); !errors.Is(err, core.ErrRetry) {
		t.Fatalf("Dream should leave out a model no administrator has reviewed: %v", err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE library_items SET reviewed_at=1 WHERE kind='models' AND id=?", radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.step(ctx, a.ID); errors.Is(err, core.ErrRetry) {
		t.Fatalf("Dream should use Radiance's own models when none is configured: %v", err)
	}
}

func TestDreamLoadsNothingWhilePeoplesWorkRuns(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at)
			VALUES (?,'image','radiance',?,'{}','queued',1,1)`, other.ID, radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10,
		ReadModels: dreaming(radiancefake.ColdModel), Scheduler: core.NewScheduler()})
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var status, message string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT status,error FROM dream_accounts WHERE account_id=?", a.ID).Scan(&status, &message)
	}); err != nil {
		t.Fatal(err)
	}
	if status != core.Waiting || message != "Waiting for Other Work to Finish" {
		t.Fatalf("status %q %q; want Dream to wait rather than load a cold model", status, message)
	}
}

func TestDreamWaitsWhilePeoplesWorkIsQueued(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,origin,created_at,updated_at)
			VALUES (?,'image','radiance',?,'{}','queued','chat',1,1)`, a.ID, radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, radiance.New(upstream.URL, "fixture")), Radiance: radiance.New(upstream.URL, "fixture"), Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10,
		ReadModels: dreaming(radiancefake.ColdModel), Scheduler: core.NewScheduler()})
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var status, message string
	var dreamJobs int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE origin='dream'").Scan(&dreamJobs); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT status,error FROM dream_accounts WHERE account_id=?", a.ID).Scan(&status, &message)
	}); err != nil {
		t.Fatal(err)
	}
	if status != core.Waiting || message != "Waiting for Other Work to Finish" || dreamJobs != 0 {
		t.Fatalf("status %q %q, %d Dream jobs; want Dream to leave its cold model while Chat's request is queued", status, message, dreamJobs)
	}
}

func TestAdmissionYieldsToWorkAskedForWhileDreamPrepared(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	other, err := db.Accounts.SignIn(ctx, "fixture-other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	resident := map[string]bool{radiancefake.ImageModel: true}
	admits := func(model string) error {
		return db.Read(ctx, func(tx *sql.Tx) error {
			return yields(ctx, tx, provenance.ProviderRadiance, []jobs.Job{{Model: model}}, resident)
		})
	}
	ask := func(account int64) {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,origin,created_at,updated_at)
				VALUES (?,'image','radiance',?,'{}','queued','chat',1,1)`, account, radiancefake.ImageModel)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := admits(radiancefake.ColdModel); err != nil {
		t.Fatalf("Dream should admit while nobody's work waits: %v", err)
	}
	ask(other.ID)
	if err := admits(radiancefake.ColdModel); !errors.Is(err, errPeopleBusy) {
		t.Fatalf("Dream should not load a cold model once someone asks for work: %v", err)
	}
	if err := admits(radiancefake.ImageModel); err != nil {
		t.Fatalf("Dream should still use a resident model while others' work runs: %v", err)
	}
	// The queue holds Dream's job behind the account's own.
	ask(a.ID)
	if err := admits(radiancefake.ImageModel); err != nil {
		t.Fatalf("Dream should keep admitting on a resident model while the account's own work waits: %v", err)
	}
	if err := admits(radiancefake.ColdModel); !errors.Is(err, errPeopleBusy) {
		t.Fatalf("Dream should not load a cold model while the account's own work waits: %v", err)
	}
}

func TestModelsRestAfterThreeFailuresInARow(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	now := time.Now()
	hour := time.Hour.Milliseconds()
	// Oldest first: broken fails thrice within six hours; flaky fails twice since it last worked;
	// stale's first failure is older than six hours; busy fails once, then three times in a row to
	// load beside other models; loaded ran again since it failed to load.
	refusal := radiance.LoadRefusal
	jobs := []struct {
		model, status string
		age           int64
		error         string
	}{{"broken", "failed", 5, ""}, {"flaky", "done", 5, ""}, {"stale", "failed", 7, ""}, {"broken", "failed", 4, ""}, {"flaky", "failed", 3, ""},
		{"stale", "failed", 2, ""}, {"broken", "cancelled", 2, ""}, {"broken", "failed", 1, ""}, {"flaky", "failed", 1, ""}, {"stale", "failed", 1, ""},
		{"busy", "failed", 4, ""}, {"busy", "failed", 3, refusal}, {"busy", "failed", 2, refusal}, {"busy", "failed", 1, "The model took too long to load"},
		{"loaded", "failed", 2, refusal}, {"loaded", "done", 1, ""}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at)
			VALUES (1,?,'single','image','failed','fixture','fixture',0)`, a.ID); err != nil {
			return err
		}
		for i, j := range jobs {
			at := now.UnixMilli() - j.age*hour
			if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,error,created_at,updated_at)
				VALUES (?,?,'image',?,'{}',?,?,?,?)`, i+1, a.ID, j.model, j.status, j.error, at, at); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)", i+1); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	resting, err := s.resting(ctx, a.ID, "image", now)
	if err != nil {
		t.Fatal(err)
	}
	want := time.UnixMilli(now.UnixMilli() - 5*hour).Add(restFor)
	if len(resting) != 2 || !resting["broken"].Equal(want) {
		t.Fatalf("a model that failed thrice in a row should rest until its first failure is six hours old: %v", resting)
	}
	if want := time.UnixMilli(now.UnixMilli() - hour).Add(4 * crowdedRest); !resting["busy"].Equal(want) {
		t.Fatalf("a model that couldn't load thrice in a row should rest for four times the first rest: %v", resting)
	}
}

func TestSeveralCardsGenerateAtOnceBesideOwnWork(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
			VALUES (?,0,'learning','','{"mixComparisons":0}')`, a.ID); err != nil {
			return err
		}
		// Own work that runs leaves Dream going: the queue holds Dream's jobs behind it.
		if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,origin,created_at,updated_at)
			VALUES (?,'image','radiance',?,'{}','running','chat',1,1)`, a.ID, radiancefake.ImageModel); err != nil {
			return err
		}
		for range 4 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,provider,source)
				VALUES (?,'single','image','pending','A reef at dawn','x',0,'radiance','explore')`, a.ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// The account's queue is paused, so Dream's jobs stay queued.
	if err := db.Jobs.SetQueuePaused(ctx, a.ID, true); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	client := radiance.New(upstream.URL, "fixture")
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Publish: func(int64, string, any) error { return nil },
		Queue: queue.New(ctx, db, nil, events.New(), provider.Radiance(db, nil, client, 20*time.Millisecond)), Enabled: func(string) bool { return false }, ImageLimit: 10,
		ReadModels: dreaming(radiancefake.ImageModel), Scheduler: core.NewScheduler()})
	generating := func() int {
		var n int
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_cards WHERE status='generating'").Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	// The fake fleet has two GPUs, so a third step leaves the other cards waiting.
	for range 3 {
		if err := s.step(ctx, a.ID); err != nil {
			t.Fatal(err)
		}
	}
	if n := generating(); n != 2 {
		t.Fatalf("%d cards generate; want one for each of Radiance's two GPUs", n)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='ready' WHERE status='generating'`); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,request,status,origin,created_at,updated_at)
			VALUES (?,'image','radiance',?,'{}','queued','chat',1,1)`, a.ID, radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	// The queue, not the worker, holds Dream's job behind the account's own.
	if n := generating(); n != 1 {
		t.Fatalf("%d cards generate; Dream should keep admitting on a resident model beside queued own work", n)
	}
}

// Pending love cards neither hide the other kinds' cards nor run back to back, and a clip of a
// picture they like goes before one written without a picture.
func TestPendingLoveCardsLeaveRoomForTheMix(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	add := func(kind, source, status string) (id int64) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,provider,source)
				VALUES (?,'single',?,?,'p','r',0,'radiance',?) RETURNING id`, a.ID, kind, status, source).Scan(&id); err != nil || status == "pending" {
				return err
			}
			var job int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,?,'m','{}','done',0,0) RETURNING id`, a.ID, kind).Scan(&job); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, job)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	for range 25 {
		add("image", "love", "pending")
	}
	revisit, plain := add("image", "revisit", "pending"), add("video", "taste", "pending")
	animate := add("video", "animate", "pending")
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Enabled: func(string) bool { return false }})
	read := func() snapshot {
		t.Helper()
		v, err := s.read(ctx, a)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	v := read()
	var others []int64
	for _, c := range v.pending {
		if c.Source != "love" {
			others = append(others, c.ID)
		}
	}
	if !slices.Equal(others, []int64{revisit, animate, plain}) || v.loved["image"] {
		t.Fatalf("read %v beside the love cards, want %v; loved %v", others, []int64{revisit, animate, plain}, v.loved)
	}
	add("image", "love", "ready")
	for range loveEvery - 1 {
		if !read().loved["image"] {
			t.Fatal("a love card should let the next cards of the mix go ahead")
		}
		add("image", "taste", "ready")
	}
	if v := read(); v.loved["image"] || v.loved["video"] {
		t.Fatalf("a love card's turn should come again: %v", v.loved)
	}
}

func TestDreamShowsWhenItResumes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,0,'learning','{}')", a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Scheduler: core.NewScheduler()})
	resumes := func() (at int64) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT resumes_at FROM dream_accounts WHERE account_id=?", a.ID).Scan(&at)
		}); err != nil {
			t.Fatal(err)
		}
		return at
	}
	resets := time.Now().Add(time.Hour)
	if err := s.limited(ctx, a.ID, 1, resets, cloudLimit); err != nil || resumes() != resets.UnixMilli() {
		t.Fatalf("a limit should show when it resets: %d %v", resumes(), err)
	}
	if err := s.poll(ctx, a.ID, 1, yieldPoll, "Waiting for Other Work to Finish"); err != nil || resumes() != 0 {
		t.Fatalf("a wait with no known end should show no time: %d %v", resumes(), err)
	}
}

func TestAdmissionRefusalWithdrawsWhileTransientErrorsRetry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	addPending := func() (id int64) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,provider,source)
				VALUES (?,'single','video','pending','draft prompt','r',0,'radiance','explore') RETURNING id`, a.ID).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	cardState := func(id int64) (status, errMsg string, attempts int) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT status,error,attempts FROM dream_cards WHERE id=?`, id).Scan(&status, &errMsg, &attempts)
		}); err != nil {
			t.Fatal(err)
		}
		return status, errMsg, attempts
	}
	var published []string
	s := New(&core.Service{
		Store: db,
		Publish: func(_ int64, event string, payload any) error {
			if card, ok := payload.(plugin.DreamCard); ok {
				published = append(published, event+":"+card.Status)
			}
			return nil
		},
		Scheduler: core.NewScheduler(),
	})

	// Permanent admission refusals withdraw immediately without retrying or failing the card.
	refusedCard := addPending()
	refusal := failures.FieldError{Field: "request.prompt", Err: errors.Join(failures.ErrInvalidJob, errors.New("refused by admission guard"))}
	if err := s.admissionFailed(ctx, a.ID, refusedCard, refusal); err != nil {
		t.Fatalf("permanent admission refusal returned error %v, want nil", err)
	}
	if status, errMsg, attempts := cardState(refusedCard); status != "withdrawn" || errMsg != "" || attempts != 0 {
		t.Fatalf("refused card = (%q, %q, attempts=%d), want (withdrawn, \"\", 0)", status, errMsg, attempts)
	}
	if !slices.Contains(published, "dream.card:withdrawn") {
		t.Fatalf("expected dream.card:withdrawn event, got %v", published)
	}
	if _, _, ready := s.Scheduler.Ready(nil); !ready {
		t.Fatal("expected Dream to signal the account immediately after withdrawing a refused card")
	}

	// Transient admission errors retry up to admissionAttempts before failing the card.
	transientCard := addPending()
	transient := errors.New("database is locked")
	for i := 1; i < admissionAttempts; i++ {
		if err := s.admissionFailed(ctx, a.ID, transientCard, transient); !errors.Is(err, transient) {
			t.Fatalf("attempt %d returned %v, want transient error", i, err)
		}
		if status, _, attempts := cardState(transientCard); status != "pending" || attempts != i {
			t.Fatalf("attempt %d card = (%q, attempts=%d), want (pending, %d)", i, status, attempts, i)
		}
	}
	if err := s.admissionFailed(ctx, a.ID, transientCard, transient); err != nil {
		t.Fatalf("final transient attempt returned %v, want nil after failing card", err)
	}
	if status, errMsg, attempts := cardState(transientCard); status != "failed" || attempts != admissionAttempts || errMsg == "" {
		t.Fatalf("final transient card = (%q, %q, attempts=%d), want failed after %d attempts", status, errMsg, attempts, admissionAttempts)
	}
}

// Loved takes the writer can't write are never made from the liked prompt instead: their card fails,
// saying so, or waits while no text model can write.
func TestLovedTakesSayWhenTheyAreNotWritten(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		assistant       *radiance.Assistant
		status, message string
	}{
		"unusable": {&radiance.Assistant{}, "failed", "The text model couldn't write usable new takes of this idea"},
		"no model": {&radiance.Assistant{Unattended: func(context.Context) bool { return false }}, "pending", "Waiting for a Text Model"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, a := dreamtest.ScreenStore(t)
			if err := library.Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) error {
				if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,error,settings)
					VALUES (?,0,'learning','','{"mixNew":0,"mixComparisons":0,"mixExisting":0,"makeVideos":false}')`, a.ID); err != nil {
					return err
				}
				_, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,source,inputs)
					VALUES (?,'pair',2,'image','pending','a lantern','love',?,'love','{}')`, a.ID, time.Now().UnixMilli())
				return err
			}); err != nil {
				t.Fatal(err)
			}
			fake := radiancefake.New()
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/chat/completions" {
					fake.ServeHTTP(w, r)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, `data: {"choices":[{"delta":{"content":"not json"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
			}))
			t.Cleanup(upstream.Close)
			client := radiance.New(upstream.URL, "fixture")
			s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Assistant: test.assistant, Publish: func(int64, string, any) error { return nil },
				Queue: queue.New(ctx, db, nil, nil, nil), Enabled: func(string) bool { return false }, ImageLimit: 10, UnseenLimit: 1000,
				ReadModels: dreaming(radiancefake.ImageModel), Scheduler: core.NewScheduler()})
			// The first step without a model lets others go ahead; with none to make, the second waits.
			for range 2 {
				if err := s.step(ctx, a.ID); err != nil {
					t.Fatal(err)
				}
			}
			var status, cardError, message string
			var jobs int
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, `SELECT c.status,coalesce(c.error,''),d.error,(SELECT count(*) FROM jobs) FROM dream_cards c
					JOIN dream_accounts d ON d.account_id=c.account_id`).Scan(&status, &cardError, &message, &jobs)
			}); err != nil {
				t.Fatal(err)
			}
			if status != test.status || cardError != test.message && message != test.message || jobs != 0 {
				t.Fatalf("card %q (%q), Dream says %q, %d jobs", status, cardError, message, jobs)
			}
		})
	}
}

// While an administrator pauses Dream for every account, a step makes nothing and a card whose job
// failed for a reason that may pass waits to run again rather than failing.
func TestStepWhileDreamIsPausedForEveryone(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{
			`INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?1,0,'exploring','{}')`,
			`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at) VALUES (1,?1,'single','image','generating','fixture','fixture',0),(2,?1,'single','image','pending','fixture','fixture',0)`,
			`INSERT INTO jobs(id,account_id,kind,model,request,status,error,temporary,origin,created_at,updated_at) VALUES (1,?1,'image','fixture','{}','failed','busy',1,'dream',0,0)`,
			`INSERT INTO dream_jobs(card_id,job_id) SELECT 1,id FROM jobs WHERE account_id=?1`,
		} {
			if _, err := tx.ExecContext(ctx, query, a.ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Jobs.SetDreamHold(ctx, true); err != nil {
		t.Fatal(err)
	}
	s := New(&core.Service{Store: db, Context: ctx, Core: dreamtest.Tasted(db, nil), Publish: func(int64, string, any) error { return nil }, Enabled: func(string) bool { return false },
		ImageLimit: 10, UnseenLimit: 1000, ReadModels: dreaming("fixture"), Scheduler: core.NewScheduler()})
	if err := s.step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var cards, status string
	var jobs int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT (SELECT group_concat(status) FROM (SELECT status FROM dream_cards ORDER BY id)),
			(SELECT status FROM dream_accounts), (SELECT count(*) FROM jobs)`).Scan(&cards, &status, &jobs)
	}); err != nil || cards != "generating,pending" || status != "exploring" || jobs != 1 {
		t.Fatalf("cards %q, saved status %q, %d jobs: %v", cards, status, jobs, err)
	}
	if _, _, woken := s.Ready(nil); woken {
		t.Fatal("Dream looks again while paused for everyone")
	}
	s.Resumed()
	if id, _, woken := s.Ready(nil); !woken || id != a.ID {
		t.Fatal("resuming Dream for everyone didn't wake it")
	}
}
