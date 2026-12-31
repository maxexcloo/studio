package answering

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

func (s *Service) displayModelName(ctx context.Context, id string) string {
	if modelnames.IsCloud(id) {
		return modelnames.FromCloudID(id)
	}
	return s.Texts().Name(ctx, id)
}

// HoldPoll and HoldLimit are the queue's: how often a reply that hasn't started asks Radiance why,
// and how long it may wait before it fails with that reason.
var HoldPoll, HoldLimit = fleet.HoldPoll, fleet.HoldLimit

// waitingForModel is a reply Radiance holds for no reason its fleet gives.
const waitingForModel = "Waiting for the model"

// WaitForMemory waits out a refusal for memory's Retry-After, showing so on the conversation, and
// returns nil to send the request again; any other refusal, or a wait past HoldLimit since start,
// returns the refusal to end the reply with its reason.
func (s *Service) WaitForMemory(ctx context.Context, account int64, c wire.Conversation, start time.Time, err error) error {
	again, ok := radiance.Again(err)
	refused, is := errors.AsType[*radiance.HTTPError](err)
	if !ok || !is || refused.Code != "insufficient_memory" || time.Since(start)+again >= HoldLimit {
		return err
	}
	s.shows.Wait(account, c.ID, fleet.WaitingForCard)
	slog.Info("Chat waits for Radiance", "conversation", c.ID, "model", c.Model, "for", again, "trace", radiance.Trace(ctx), "error", err)
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-time.After(again):
		return nil
	}
}

// held is the reply's failure once it has waited HoldLimit, named for what the conversation shows.
func (s *Service) held(id string) fleet.HeldError {
	why, _, _ := strings.Cut(s.shows.WaitsFor(id), " · ")
	return fleet.HeldError{Why: cmp.Or(why, waitingForModel)}
}

// InputTokens counts a prompt's tokens on a Radiance model. Radiance answers only once the model
// is open, so for one that isn't the conversation shows opening first; a refusal for memory is
// waited out as for the reply, and the count ends with the reason once the reply has waited
// HoldLimit since start.
func (s *Service) InputTokens(ctx context.Context, account int64, c wire.Conversation, opening string, start time.Time,
	messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	counting, cancel := context.WithDeadline(ctx, start.Add(HoldLimit))
	defer cancel()
	for {
		s.shows.Wait(account, c.ID, opening)
		tokens, err := s.countWhileHeld(counting, account, c, messages, tools)
		if err == nil {
			return tokens, nil
		}
		if counting.Err() == nil {
			if err = s.WaitForMemory(counting, account, c, start, err); err == nil {
				continue
			}
		}
		switch {
		case ctx.Err() != nil:
			return 0, context.Cause(ctx)
		case counting.Err() != nil:
			return 0, s.held(c.ID)
		}
		return 0, err
	}
}

// countWhileHeld counts as InputTokens does, showing meanwhile why Radiance holds the count.
func (s *Service) countWhileHeld(ctx context.Context, account int64, c wire.Conversation, messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	following, stop := context.WithCancel(ctx)
	var follow sync.WaitGroup
	defer follow.Wait()
	defer stop()
	follow.Go(func() {
		name := s.Texts().Name(following, c.Model)
		fleet.FollowLoad(following, fleet.HoldReason(s.Radiance, s.Store.Models, c.Model), func(why string) {
			if why != "" {
				s.shows.Wait(account, c.ID, named(why, name))
			}
		})
	})
	return s.Radiance.InputTokens(ctx, c.Model, messages, tools)
}

// PausedLine is a reply cut short because its model made way for another, until that model is back.
const PausedLine = "Paused for another model"

// RetryLine says a reply that failed with err is tried again.
func (s *Service) RetryLine(ctx context.Context, c wire.Conversation, err error) string {
	if radiance.MadeWay(err) {
		return PausedLine
	}
	return "Retrying " + s.displayModelName(ctx, c.Model) + "…"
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
func (s *Service) showsLoad(id, name string) bool {
	why := s.shows.WaitsFor(id)
	return why != "" && why == named(why, name) && why != fleet.WaitingForCard && why != fleet.WaitingForMemory
}
