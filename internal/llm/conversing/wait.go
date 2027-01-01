package conversing

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// waitingForModel is a reply Radiance holds for no reason its fleet gives.
const waitingForModel = "Waiting for the model"

// WaitForMemory waits out a refusal for memory's Retry-After, showing so on the conversation, and
// returns nil to send the request again; any other refusal, or a wait past Hold.Limit since start,
// returns the refusal to end the reply with its reason.
func (r Reply) WaitForMemory(ctx context.Context, start time.Time, err error) error {
	again, ok := radiance.Again(err)
	refused, is := errors.AsType[*radiance.HTTPError](err)
	if !ok || !is || refused.Code != "insufficient_memory" || time.Since(start)+again >= r.Hold.Limit {
		return err
	}
	r.Show(r.Hold.Card)
	slog.Info("Chat waits for Radiance", "conversation", r.Conversation, "model", r.Model, "for", again, "trace", radiance.Trace(ctx), "error", err)
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-time.After(again):
		return nil
	}
}

// held is the reply's failure once it has waited Hold.Limit, named for what the conversation shows.
func (r Reply) held() error {
	why, _, _ := strings.Cut(r.Shown(), " · ")
	return r.Hold.Fail(cmp.Or(why, waitingForModel))
}

// InputTokens counts a prompt's tokens on a Radiance model. Radiance answers only once the model
// is open, so for one that isn't the conversation shows opening first; a refusal for memory is
// waited out as for the reply, and the count ends with the reason once the reply has waited
// Hold.Limit since start.
func (r Reply) InputTokens(ctx context.Context, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	counting, cancel := context.WithDeadline(ctx, start.Add(r.Hold.Limit))
	defer cancel()
	for {
		r.Show(opening)
		tokens, err := r.countWhileHeld(counting, messages, tools)
		if err == nil {
			return tokens, nil
		}
		if counting.Err() == nil {
			if err = r.WaitForMemory(counting, start, err); err == nil {
				continue
			}
		}
		switch {
		case ctx.Err() != nil:
			return 0, context.Cause(ctx)
		case counting.Err() != nil:
			return 0, r.held()
		}
		return 0, err
	}
}

// countWhileHeld counts as InputTokens does, showing meanwhile why Radiance holds the count.
func (r Reply) countWhileHeld(ctx context.Context, messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	following, stop := context.WithCancel(ctx)
	var follow sync.WaitGroup
	defer follow.Wait()
	defer stop()
	follow.Go(func() {
		name := r.Texts.Name(following, r.Model)
		r.Hold.Follow(following, func(why string) {
			if why != "" {
				r.Show(named(why, name))
			}
		})
	})
	return r.Texts.Radiance.InputTokens(ctx, r.Model, messages, tools)
}

// LoadingLine says the model named name loads.
func LoadingLine(name string) string {
	return "Loading " + name
}

// named is a reason Radiance's fleet gives, with a model it loads or restores named name, as the
// picker names it: a pool's member loads under the pool's name.
func named(why, name string) string {
	verb, _, _ := strings.Cut(why, " ")
	if verb != "Loading" && verb != "Restoring" {
		return why
	}
	if _, detail, ok := strings.Cut(why, " · "); ok {
		name += " · " + detail
	}
	return verb + " " + name
}

// showsLoad reports whether the conversation already shows the model named name loading or being
// restored, perhaps with how far that is.
func (r Reply) showsLoad(name string) bool {
	why := r.Shown()
	return why != "" && why == named(why, name) && why != r.Hold.Card && why != r.Hold.Memory
}
