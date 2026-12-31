package asking

import (
	"context"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// TurnPoll is how often a text request waiting for other work on the graphics cards to end looks again.
var TurnPoll = 2 * time.Second

// Cards is who else works on Radiance's graphics cards, which the queue knows.
type Cards interface {
	// TextMember is the member of model a text request names now, or model itself.
	TextMember(ctx context.Context, model string) string
	// AskTurn looks once whether a text request for model may go. person says someone waits on it, and holding
	// that an earlier look held background runs back for it (Turn.Held).
	AskTurn(ctx context.Context, model string, person, holding bool) Turn
	// EndHold lets the background runs one request held back go on.
	EndHold()
}

// Turn is what one look at the cards found.
type Turn struct {
	// Go says the request may go now, to Model.
	Go    bool
	Model string
	// Held says this look held background runs back until EndHold.
	Held bool
	// Wake closes when work on the cards ends, so it is worth another look.
	Wake <-chan struct{}
}

// forWorkKey marks a text request made for a job's own preparation, such as rewriting its prompt,
// which its run waits on.
type forWorkKey struct{}

// ForWork marks ctx's text requests as ones a job's run waits on, which never wait for a turn.
func ForWork(ctx context.Context) context.Context { return context.WithValue(ctx, forWorkKey{}, true) }

// Turns waits, for each text request, while it would load its model over image and video work, and names the model
// to ask (radiance.Client.Turn). One a job's run waits on goes at once. One a person waits on, such as Chat's or
// Enhance's, waits for people's work alone; a background one waits for Dream's too, and holds Dream's next run from
// when it starts waiting until done, so text gathers between Dream's runs rather than evicting one's model.
func Turns(cards Cards) func(ctx context.Context, model string) (asked string, done func(), err error) {
	return func(ctx context.Context, model string) (string, func(), error) {
		if ctx.Value(forWorkKey{}) != nil {
			return model, func() {}, nil
		}
		model = cards.TextMember(ctx, model)
		person := !radiance.InBackground(ctx)
		holding := false
		done := func() {
			if holding {
				cards.EndHold()
			}
		}
		for {
			turn := cards.AskTurn(ctx, model, person, holding)
			holding = holding || turn.Held
			if turn.Go {
				return turn.Model, done, nil
			}
			timer := time.NewTimer(TurnPoll)
			select {
			case <-ctx.Done():
				timer.Stop()
				done()
				return model, func() {}, ctx.Err()
			case <-turn.Wake:
				timer.Stop()
			case <-timer.C:
			}
		}
	}
}
