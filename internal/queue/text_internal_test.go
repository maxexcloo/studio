package queue

import (
	"context"
	"errors"
	"testing"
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
