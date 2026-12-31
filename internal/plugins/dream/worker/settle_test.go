package worker

import (
	"context"
	"database/sql"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// settleFixture is Dream with one generating card whose only job has ended, and no step running.
type settleFixture struct {
	*Service
	account accounts.Account
	mu      sync.Mutex
	told    []string
}

func newSettleFixture(t *testing.T, job jobs.Job, reruns, paused int) *settleFixture {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	db, a := dreamtest.ScreenStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,?,'learning','{"mixComparisons":0}')`, a.ID, paused); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,provider,source)
			VALUES (1,?,'single','image','generating','A reef at dawn','x',0,'radiance','explore')`, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,provider,model,request,status,temporary,origin,created_at,updated_at)
			VALUES (1,?,'image','radiance',?,'{"prompt":"A reef at dawn"}',?,?,'dream',1,1)`, a.ID, radiancefake.ImageModel, job.Status, job.Temporary); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,rerun) VALUES (1,1,?)", reruns)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// The account's queue is paused, so a job run again stays queued.
	if err := db.Jobs.SetQueuePaused(ctx, a.ID, true); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	client := radiance.New(upstream.URL, "fixture")
	f := &settleFixture{account: a}
	f.Service = New(&core.Service{Store: db, Core: dreamtest.Tasted(db, client), Radiance: client, Context: ctx, Enabled: func(string) bool { return false }, ImageLimit: 10,
		Queue: queue.New(ctx, db, nil, events.New(), provider.Radiance(db, nil, client, 20*time.Millisecond)), ReadModels: dreaming(radiancefake.ImageModel), Scheduler: core.NewScheduler(),
		Publish: func(_ int64, _ string, payload any) error {
			if card, ok := payload.(plugin.DreamCard); ok {
				f.mu.Lock()
				f.told = append(f.told, card.Status)
				f.mu.Unlock()
			}
			return nil
		}})
	t.Cleanup(stop)
	return f
}

// card is the card's status, how many jobs it has had, and how many of them still stand.
func (f *settleFixture) card(t *testing.T) (status string, jobs, active int) {
	t.Helper()
	if err := f.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT c.status,count(*),sum(d.active) FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id WHERE c.id=1").Scan(&status, &jobs, &active)
	}); err != nil {
		t.Fatal(err)
	}
	return status, jobs, active
}

// A job's end settles its card with no step to do it, as Dream's one step may be writing its next
// idea. Ends that come together settle the card, or run its member again, once.
func TestAJobsEndSettlesItsCardWithoutAStep(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]struct {
		job            jobs.Job
		reruns, paused int
		want           string
		jobs           int
	}{
		"done":                     {job: jobs.Job{Status: "done"}, want: "ready", jobs: 1},
		"failed for good":          {job: jobs.Job{Status: "failed"}, want: "failed", jobs: 1},
		"cancelled":                {job: jobs.Job{Status: "cancelled"}, want: "failed", jobs: 1},
		"failed again":             {job: jobs.Job{Status: "failed", Temporary: true}, reruns: 2, want: "failed", jobs: 1},
		"failed, Dream paused":     {job: jobs.Job{Status: "failed", Temporary: true}, paused: 1, want: "failed", jobs: 1},
		"failed, to run once more": {job: jobs.Job{Status: "failed", Temporary: true}, want: "generating", jobs: 2},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newSettleFixture(t, end.job, end.reruns, end.paused)
			end.job.ID, end.job.Origin, end.job.Model = 1, "dream", radiancefake.ImageModel
			var ends sync.WaitGroup
			for range 4 {
				ends.Go(func() { f.JobFinished(f.account.ID, end.job) })
			}
			ends.Wait()
			// Shutdown waits for what the ends started.
			stopped, stop := context.WithCancel(t.Context())
			stop()
			f.Shutdown(stopped)
			if status, jobs, active := f.card(t); status != end.want || jobs != end.jobs || active != 1 {
				t.Fatalf("the card is %s with %d jobs, %d standing; want %s with %d, one standing", status, jobs, active, end.want, end.jobs)
			}
			var want []string
			if end.want != "generating" {
				want = []string{end.want}
			}
			if !slices.Equal(f.told, want) {
				t.Fatalf("screens heard %v, want %v", f.told, want)
			}
		})
	}
}

// A job may end before the step that queued it says its card generates, which would hide a card
// already ready from the deck.
func TestASettledCardIsNotCalledGenerating(t *testing.T) {
	t.Parallel()
	f := newSettleFixture(t, jobs.Job{Status: "done"}, 0, 0)
	for range 2 {
		if err := f.tellGenerating(t.Context(), f.account.ID, 1); err != nil {
			t.Fatal(err)
		}
		if err := f.reconcile(t.Context(), f.account.ID); err != nil {
			t.Fatal(err)
		}
	}
	if want := []string{"generating", "ready"}; !slices.Equal(f.told, want) {
		t.Fatalf("screens heard %v, want %v", f.told, want)
	}
}

// characterFixture is a paused Dream with a character it was making, whose pictures of these roles are done.
func characterFixture(t *testing.T, roles ...string) *settleFixture {
	t.Helper()
	f := newSettleFixture(t, jobs.Job{Status: "done"}, 0, 1)
	if err := f.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for _, statement := range []string{
			"DELETE FROM dream_jobs",
			`UPDATE dream_cards SET source='character',format='set',members=6,inputs='{"character":{"name":"Mara","appearance":"a sailor"}}'`,
		} {
			if _, err := tx.Exec(statement); err != nil {
				return err
			}
		}
		for i, role := range roles {
			if _, err := tx.Exec(`INSERT INTO jobs(id,account_id,kind,provider,model,request,status,origin,created_at,updated_at)
				VALUES (?,?,'image','radiance','m','{}','done','dream',1,1)`, 10+i, f.account.ID); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,hidden,created_at)
				VALUES (?1,?2,'image',?2,1,1,0,'image/png','x','m',1,1)`, f.account.ID, 10+i); err != nil {
				return err
			}
			if _, err := tx.Exec("INSERT INTO dream_jobs(card_id,job_id,label) VALUES (1,?,?)", 10+i, role); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *settleFixture) status(t *testing.T) (status string) {
	t.Helper()
	if err := f.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRow("SELECT status FROM dream_cards WHERE id=1").Scan(&status)
	}); err != nil {
		t.Fatal(err)
	}
	return status
}

// A character whose last picture ends once Dream is paused still joins the deck.
func TestAPausedDreamSettlesAWholeCharacter(t *testing.T) {
	t.Parallel()
	var roles []string
	for _, card := range prompts.Cards.Usual() {
		roles = append(roles, card.Role)
	}
	f := characterFixture(t, roles...)
	if err := f.step(t.Context(), f.account.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.status(t); got != "ready" {
		t.Errorf("a whole character is %s while Dream is paused", got)
	}
}

// A character with pictures left to make waits while Dream may make them, but not once it makes no images.
func TestACharacterLeftUnfinishedWaitsOnlyForPicturesToCome(t *testing.T) {
	t.Parallel()
	f := characterFixture(t)
	settle := func(state wire.AccountState) {
		t.Helper()
		if _, _, err := f.settleCharacter(t.Context(), f.account, state, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	settle(wire.AccountState{})
	if got := f.status(t); got != "generating" {
		t.Fatalf("an unfinished character is %s, want generating", got)
	}
	none := 0
	settle(wire.AccountState{OwnLimits: wire.Allocation{ImageLimit: &none}})
	if got := f.status(t); got != "withdrawn" {
		t.Errorf("an unfinished character is %s with a daily limit of 0", got)
	}
}

// A picture that ends between the look and the step that makes the next ones waits for its own look.
func TestNothingIsMadeFromAPictureNotLookedAt(t *testing.T) {
	t.Parallel()
	f := characterFixture(t, "face")
	var cards []wire.Card
	if err := f.Store.Read(t.Context(), func(tx *sql.Tx) (err error) {
		cards, _, err = openCharacters(t.Context(), tx, f.account.ID)
		return err
	}); err != nil || len(cards) != 1 {
		t.Fatalf("read %d characters: %v", len(cards), err)
	}
	before := cards[0]
	before.Jobs = []wire.CardJob{{ID: before.Jobs[0].ID, Status: "running"}}
	for name, looked := range map[string]*wire.Card{"none looked at": nil, "looked at while it ran": &before} {
		if made, err := f.continueCharacter(t.Context(), f.account, snapshot{looked: looked}, cards[0], time.Now()); made || err != nil {
			t.Errorf("%s: went on to the next pictures: %v", name, err)
		}
	}
}
