package queue

import (
	"context"
	"errors"
	"testing"
	"time"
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
		return f.q.TextTurn(ctx, model)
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
		_, err := f.q.TextTurn(t.Context(), "cold")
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
	if got, err := f.q.TextTurn(t.Context(), "cold"); err != nil || got != "cold" {
		t.Fatalf("the person's request = %q, %v", got, err)
	}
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
