package turn

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/conversing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// errToolRounds ends a turn whose model kept calling tools instead of replying.
var errToolRounds = errors.New("Chat reached its tool-round limit")

var errBlank = errors.New("The model sent an empty reply — try again or switch models")

func (s *Service) finish(ctx context.Context, a accounts.Account, c wire.Conversation, last *wire.Message, failure error) {
	// A stopped turn leaves the conversation idle, its partial reply saved.
	stopped := failure != nil && errors.Is(context.Cause(ctx), answering.ErrStopped)
	// A turn Studio's shutdown cut stays running, and resumes when Studio starts again.
	if failure != nil && !stopped && s.Context.Err() != nil {
		return
	}
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	status, message := "idle", ""
	if failure != nil && !stopped {
		status, message = "failed", failed(failure)
		slog.Warn("Chat reply interrupted", "conversation", c.ID, "trace", radiance.Trace(ctx), "error", failure)
	}
	if stopped {
		// A reply stopped before its first word is kept empty, so the thread still shows it stopped.
		if last == nil {
			last = &wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant"}, Stats: &wire.Stats{Model: c.Model}}
		}
		if last.Stats != nil {
			last.Stats.Stopped = true
		}
	}
	records, err := s.conversations.EndTurn(ctx, a.ID, c, status, message, last)
	if err != nil {
		slog.Error("save Chat reply", "conversation", c.ID, "error", err)
		return
	}
	for _, m := range records {
		conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: m})
	}
	if stopped {
		status = "stopped"
	}
	plugin.ChatTurnEnded.Publish(s.Publish, a.ID, plugin.ChatTurn{ConversationID: c.ID, Turn: c.Turn, Status: status, Error: message, Title: c.Title})
}

// failed says why a reply failed: one plain sentence for the thread to show beside Retry, then on
// the next line, when there is one, the reason as reported, which the thread keeps folded away.
func failed(err error) string {
	refused, _ := errors.AsType[*radiance.HTTPError](err)
	ended, _ := errors.AsType[*radiance.StreamError](err)
	held, isHeld := errors.AsType[fleet.HeldError](err)
	switch {
	case radiance.MadeWay(err):
		return radiance.MadeWayReason
	case ended != nil && ended.Upstream == "" && radiance.LoadFailure(ended.Code) != "":
		return ended.Error()
	case ended != nil && radiance.IsBillingError(0, ended.Message, ended.Code):
		return radiance.BillingErrorMessage
	case ended != nil:
		return assistant.Because(cmp.Or(ended.Upstream, "Radiance")+" stopped this reply", ended.Error())
	case isHeld:
		return held.Error()
	case errors.Is(err, choosing.ErrModel), errors.Is(err, errBlank), errors.Is(err, safety.ErrRefused):
		return err.Error()
	case errors.Is(err, errToolRounds):
		return "Reached the tool-round limit — send a follow-up to continue"
	case errors.Is(err, asking.ErrUnusable):
		return "The model returned an unreadable reply — try again or switch models"
	case refused != nil && refused.Upstream == "" && radiance.LoadFailure(refused.Code) != "":
		return refused.Error()
	case errors.Is(err, context.Canceled):
		return "Studio stopped during this reply"
	case refused != nil && radiance.IsBillingError(refused.Status, refused.Message, refused.Code):
		return radiance.BillingErrorMessage
	case refused != nil && refused.Status == http.StatusBadGateway && refused.Upstream != "":
		return radiance.GatewayErrorMessage
	case refused != nil && (refused.Status == http.StatusTooManyRequests || refused.Status == http.StatusServiceUnavailable && refused.Message != ""):
		return "The model is busy"
	case refused != nil && refused.Status == http.StatusBadRequest && conversing.TooLong.MatchString(refused.Message):
		return "Too long for this model"
	case refused != nil && radiance.SafeMessage(refused.Message) != "":
		return assistant.Because("The model could not reply", refused.Message)
	case refused != nil && refused.Status >= http.StatusBadGateway && refused.Status <= http.StatusGatewayTimeout:
		return "The model server returned a temporary error — try again"
	case refused != nil && refused.Status >= http.StatusInternalServerError:
		return "The model server returned an error"
	case refused != nil:
		return "The model refused this message — edit it or switch models"
	case errors.Is(err, context.DeadlineExceeded):
		return "The model took too long to reply"
	case errors.Is(err, radiance.ErrEnded):
		if strings.Contains(err.Error(), "Cloud gateway") {
			return "Cloud gateway stopped this reply"
		}
		return "Radiance stopped this reply"
	case radiance.Lost(err):
		return "Could not reach the model — try again in a moment"
	}
	return "Studio could not finish this reply"
}
