package queue

import (
	"context"
	"errors"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A text request that would load its model waits while a person's run goes on, so the run keeps
// its model; one for a resident model, or one the run itself waits on, goes at once.
func TestTextWaitsForAPersonsRun(t *testing.T) {
	textPoll = 10 * time.Millisecond
	t.Cleanup(func() { textPoll = 2 * time.Second })
	f := newAffinityFixture(t)
	f.admit("warm", "")
	f.next()
	f.admit("warm", "")
	ask := func(ctx context.Context, model string) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
		defer cancel()
		asked, done, err := f.q.TextTurn(ctx, model)
		done()
		return asked, err
	}
	if _, err := ask(t.Context(), "cold"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a text request for a cold model went during the run: %v", err)
	}
	if got, err := ask(t.Context(), "warm"); err != nil || got != "warm" {
		t.Fatalf("a resident model's request = %q, %v", got, err)
	}
	if got, err := ask(forWork(t.Context()), "cold"); err != nil || got != "cold" {
		t.Fatalf("the run's own request = %q, %v", got, err)
	}
	f.provider.finish <- struct{}{}
	f.next()
	f.provider.finish <- struct{}{}
	done := make(chan error, 1)
	go func() {
		_, finished, err := f.q.TextTurn(t.Context(), "cold")
		finished()
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the text request still waits after the run")
	}
}

// A text request a person waits on stops Dream's run it would load over, which waits again.
func TestPersonsTextStopsDream(t *testing.T) {
	f := newAffinityFixture(t)
	dream := f.admit("warm", "dream")
	f.next()
	// Only a run sent to Radiance gives way, and the fixture reports the start just before the send.
	<-f.q.activeRun(dream.ID).submitted
	got, done, err := f.q.TextTurn(t.Context(), "cold")
	if err != nil || got != "cold" {
		t.Fatalf("the person's request = %q, %v", got, err)
	}
	done()
	if got := f.next(); got != dream.ID {
		t.Fatalf("job %d started, want Dream's %d again once it gave way", got, dream.ID)
	}
	f.q.mu.Lock()
	stopped := f.q.stopped[dream.ID]
	f.q.mu.Unlock()
	if stopped != 1 {
		t.Fatalf("Dream's job gave way %d times, want 1", stopped)
	}
}

// A job stopped for people's work waits twice as long, however often it was stopped.
func TestAStoppedJobWaitsTwiceAsLongAtMost(t *testing.T) {
	f := newAffinityFixture(t)
	f.q.SetQuiet(10 * time.Minute)
	f.q.Attend()
	for stopped, want := range map[int]time.Duration{0: 10 * time.Minute, 1: 20 * time.Minute, 5: 20 * time.Minute} {
		f.q.mu.Lock()
		f.q.stopped[7] = stopped
		f.q.mu.Unlock()
		until, err := f.q.QuietUntil(t.Context(), 7)
		if waits := until.Sub(time.UnixMilli(f.q.Attended())); err != nil || waits != want {
			t.Errorf("stopped %d times, it waits %v, %v; want %v", stopped, waits, err, want)
		}
	}
}

// A stopped job's longer wait holds back no other, whichever was placed first.
func TestAStoppedJobHoldsBackNoOther(t *testing.T) {
	for _, stopped := range []int64{1, 2} {
		synctest.Test(t, func(t *testing.T) {
			f := newAffinityFixture(t)
			f.q.SetQuiet(5 * time.Minute)
			f.q.stopped[stopped] = 1
			f.q.Attend()
			f.admit("warm", "dream")
			f.admit("warm", "dream")
			started := func() int {
				synctest.Wait()
				return len(f.provider.started)
			}
			time.Sleep(4 * time.Minute)
			if n := started(); n != 0 {
				t.Fatalf("%d jobs started within the quiet", n)
			}
			time.Sleep(2 * time.Minute)
			if n := started(); n != 1 {
				t.Fatalf("%d jobs started once the quiet had passed, want 1", n)
			}
			if got := f.next(); got == stopped {
				t.Fatalf("job %d started, though it was stopped", got)
			}
			f.provider.finish <- struct{}{}
			time.Sleep(3 * time.Minute)
			if n := started(); n != 0 {
				t.Fatal("the stopped job should wait twice as long")
			}
			time.Sleep(2 * time.Minute)
			if n := started(); n != 1 {
				t.Fatal("the stopped job should start once twice the quiet has passed")
			}
		})
	}
}

// Background text waits out Dream's run rather than load over it, and Dream's next run waits until
// the text is done, so text runs between Dream's runs.
func TestBackgroundTextGoesBetweenDreamsRuns(t *testing.T) {
	textPoll = 10 * time.Millisecond
	t.Cleanup(func() { textPoll = 2 * time.Second })
	f := newAffinityFixture(t)
	f.admit("warm", "dream")
	f.next()
	next := f.admit("warm", "dream")
	type turn struct {
		asked string
		done  func()
	}
	went := make(chan turn, 1)
	go func() {
		asked, done, err := f.q.TextTurn(radiance.WithBackground(t.Context()), "cold")
		if err != nil {
			t.Error(err)
		}
		went <- turn{asked, done}
	}()
	select {
	case <-went:
		t.Fatal("background text went during Dream's run")
	case <-time.After(100 * time.Millisecond):
	}
	f.provider.finish <- struct{}{}
	text := <-went
	if text.asked != "cold" {
		t.Fatalf("asked %q", text.asked)
	}
	f.idle()
	text.done()
	if got := f.next(); got != next.ID {
		t.Fatalf("job %d started, want Dream's next %d once the text was done", got, next.ID)
	}
}

// Upkeep goes between Dream's runs, and gives up its hold when someone's own work arrives.
func TestBetweenDreamHoldsItsNextRun(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "dream")
	f.next()
	next := f.admit("warm", "dream")
	went := make(chan func(), 1)
	between := func() {
		done, _ := f.q.BetweenDream(t.Context())
		went <- done
	}
	go between()
	select {
	case <-went:
		t.Fatal("went during Dream's run")
	case <-time.After(100 * time.Millisecond):
	}
	f.provider.finish <- struct{}{}
	done := <-went
	if done == nil {
		t.Fatal("did not go once Dream's run ended")
	}
	f.idle()
	done()
	if got := f.next(); got != next.ID {
		t.Fatalf("job %d started, want Dream's next %d", got, next.ID)
	}
	f.admit("warm", "")
	between()
	if done := <-went; done != nil {
		t.Fatal("held Dream while someone's own work waits")
	}
}

// Dream's next run waits for the gap only once its current one has ended, and goes once the gap is done with.
func TestTheGapHoldsDreamsNextRun(t *testing.T) {
	f := newAffinityFixture(t)
	f.admit("warm", "dream")
	f.next()
	next := f.admit("warm", "dream")
	open := make(chan func(), 1)
	go func() {
		done, ok := f.q.DreamGap(t.Context())
		if !ok {
			t.Error("no gap came between two runs")
		}
		open <- done
	}()
	select {
	case <-open:
		t.Fatal("the gap opened during Dream's run")
	case <-time.After(100 * time.Millisecond):
	}
	f.q.mu.Lock()
	holds := f.q.holdsDream()
	f.q.mu.Unlock()
	if holds {
		t.Error("Dream's next run was held before its current one ended")
	}
	f.provider.finish <- struct{}{}
	done := <-open
	f.idle()
	done()
	if got := f.next(); got != next.ID {
		t.Fatalf("job %d started, want Dream's next %d", got, next.ID)
	}
}

// No gap is coming without Dream's next run behind the one under way, nor once someone's own work comes, and whoever
// waits for one is told as soon as that is so: at live's textPoll only the run's end wakes it, just as that work goes.
func TestNoGapIsAwaitedInVain(t *testing.T) {
	f := newAffinityFixture(t)
	none := func(when string) {
		t.Helper()
		start := time.Now()
		if _, ok := f.q.DreamGap(t.Context()); ok || time.Since(start) > 5*time.Second {
			t.Errorf("%s: a gap was awaited", when)
		}
	}
	none("with nothing under way")
	f.admit("warm", "dream")
	f.next()
	none("with nothing behind Dream's run")
	f.admit("warm", "dream")
	told := make(chan bool, 1)
	go func() {
		_, ok := f.q.DreamGap(t.Context())
		told <- ok
	}()
	select {
	case <-told:
		t.Fatal("no gap was awaited with another run waiting")
	case <-time.After(100 * time.Millisecond):
	}
	f.admit("warm", "")
	select {
	case ok := <-told:
		if ok {
			t.Error("the gap was taken before someone's own work")
		}
	case <-time.After(5 * time.Second):
		t.Error("whoever waited wasn't told that no gap is coming")
	}
	none("with someone's own work waiting")
}

// A job waiting for another model's run says about how long that run has left, from its pace.
func TestWaitSaysHowLongTheRunHasLeft(t *testing.T) {
	q := &Queue{active: map[int64]*run{}}
	if got := q.finishesIn("warm"); got != "" {
		t.Fatalf("no run says %q", got)
	}
	r := &run{model: "warm", paced: true, sent: time.Now().Add(-2 * time.Minute)}
	r.job.Progress = 40
	q.active[1] = r
	if got := q.finishesIn("warm"); got != ", about 3 min" {
		t.Fatalf("a run 40%% done in 2 min says %q", got)
	}
}

// A replay of 24 Dec, 15:50 (#4564), on a Radiance holding one model at a time: a Dream run holds
// the cards when a person sends a run of pictures and, at once, a job on another model; the 35B
// writer asks for its turn in the background. The person's run starts at once and keeps its model
// to the end, the other job follows it, the writer goes once people's work is done, and Dream's job
// runs again last, so each model loads once. That hour loaded the person's model three times and
// kept them waiting 3 min 20 s for Dream's clip first.
func TestReplayAPersonsRunDuringADreamRun(t *testing.T) {
	textPoll = 10 * time.Millisecond
	t.Cleanup(func() { textPoll = 2 * time.Second })
	l := &loads{resident: "warm"}
	f := newLoadingFixture(t, l)
	dream := f.admit("warm", "dream")
	started := []int64{f.next()}
	run := make([]int64, 10)
	for i := range run {
		run[i] = f.admit("cold", "").ID
	}
	other := f.admit("cool", "")
	wrote := make(chan func(), 1)
	go func() {
		_, done, err := f.q.TextTurn(radiance.WithBackground(t.Context()), "chill")
		if err != nil {
			t.Error(err)
		}
		wrote <- done
	}()
	for range len(run) + 1 {
		started = append(started, f.next())
		f.provider.finish <- struct{}{}
	}
	done := <-wrote
	l.load("chill")
	done()
	started = append(started, f.next())
	want := slices.Concat([]int64{dream.ID}, run, []int64{other.ID, dream.ID})
	if !slices.Equal(started, want) {
		t.Fatalf("started %v, want %v", started, want)
	}
	if want := []string{"cold", "cool", "chill", "warm"}; !slices.Equal(l.models, want) {
		t.Fatalf("loaded %v, want %v", l.models, want)
	}
}
