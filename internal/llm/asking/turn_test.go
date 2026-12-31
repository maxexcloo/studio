package asking

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// busyCards let a request go on the look after free looks, holding background runs back from the first that waits.
type busyCards struct {
	free          int
	looks, held   int
	person, ended bool
	wake          chan struct{}
}

func (c *busyCards) TextMember(_ context.Context, model string) string { return model + "-one" }

func (c *busyCards) AskTurn(_ context.Context, model string, person, holding bool) Turn {
	c.looks++
	c.person = person
	if c.looks > c.free {
		return Turn{Go: true, Model: model + "-fits"}
	}
	turn := Turn{Model: model, Wake: c.wake, Held: !person && !holding}
	if turn.Held {
		c.held++
	}
	return turn
}

func (c *busyCards) EndHold() { c.held--; c.ended = true }

func TestTurnsWaitForTheCards(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cards, start := &busyCards{free: 3}, time.Now()
		asked, done, err := Turns(cards)(radiance.WithBackground(t.Context()), "m")
		if asked != "m-one-fits" || err != nil || time.Since(start) != 3*TurnPoll || cards.person {
			t.Errorf("asked %q after %v (a person's: %v): %v", asked, time.Since(start), cards.person, err)
		}
		if cards.held != 1 {
			t.Errorf("%d holds while it waited and asks, want one", cards.held)
		}
		if done(); cards.held != 0 {
			t.Errorf("%d holds once done", cards.held)
		}

		// A person's holds nothing, and looks again as soon as work ends.
		cards, start = &busyCards{free: 1, wake: make(chan struct{})}, time.Now()
		close(cards.wake)
		_, done, err = Turns(cards)(t.Context(), "m")
		if done(); err != nil || cards.ended || !cards.person || time.Since(start) != 0 {
			t.Errorf("a person's went after %v, holding %v: %v", time.Since(start), cards.ended, err)
		}

		// One given up on lets go of what it held.
		cards = &busyCards{free: 9}
		ctx, cancel := context.WithTimeout(radiance.WithBackground(t.Context()), time.Second)
		defer cancel()
		if _, _, err := Turns(cards)(ctx, "m"); !errors.Is(err, context.DeadlineExceeded) || cards.held != 0 || !cards.ended {
			t.Errorf("given up on with %d holds: %v", cards.held, err)
		}

		// A job's own never looks.
		cards = &busyCards{free: 9}
		if asked, _, err := Turns(cards)(ForWork(t.Context()), "m"); asked != "m" || err != nil || cards.looks != 0 {
			t.Errorf("a job's own asked %q after %d looks: %v", asked, cards.looks, err)
		}
	})
}
