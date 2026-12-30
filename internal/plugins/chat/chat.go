// Package chat is Studio's conversations. The writing its text models do for other screens is
// internal/assistant's, part of every Studio, which Chat writes with too.
//
// Of Taste, Chat follows the Always and Never rules, and the rest only once Chats is turned on in
// Taste. Chat has no image model selector.
package chat

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

type Plugin struct{}

func (Plugin) Description() string {
	return "Talks with models that make and edit media."
}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

// errToolRounds ends a turn whose model kept calling tools instead of replying.
var errToolRounds = errors.New("Chat reached its tool-round limit")

var errBlank = errors.New("The model sent an empty reply — try again or switch models")

var errImages = errors.New("Choose up to 8 of your own images")

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Chat has no plugin settings")
	}
	s := newService(assistant.New(deps))
	tasks := []func(context.Context){s.shutdown, s.resume, s.files.Tidy}
	return plugin.Contribution{
		Migrations: migrations.Files, Tools: map[string]plugin.Tool{"chat_presets": s.presets.Tool()},
		Offers: domains.Offers{Chats: s.origin},
		Tasks:  tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/conversations", Handler: handle(200, s.conversations.List)},
			{Method: "POST", Path: "/conversations", Handler: handle(201, s.createConversation)},
			{Method: "GET", Path: "/conversations/{id}", Handler: handle(200, s.conversations.Open)},
			{Method: "PUT", Path: "/conversations/{id}", Handler: handle(200, s.conversations.Edit)},
			{Method: "DELETE", Path: "/conversations/{id}", Handler: handle(200, s.conversations.Delete)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/run", Handler: handle(202, s.runCall)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/allow", Handler: handle(202, s.allowCall)},
			{Method: "PUT", Path: "/conversations/{id}/draft", Handler: handle(200, s.conversations.SetUnsent)},
			{Method: "POST", Path: "/conversations/{id}/fork", Handler: handle(201, s.conversations.Fork)},
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: handle(202, s.start)},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(202, s.resend)},
			{Method: "DELETE", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(200, s.conversations.Remove)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/steer", Handler: handle(202, s.steer)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/version", Handler: handle(200, s.conversations.Version)},
			{Method: "PUT", Path: "/conversations/{id}/read", Handler: handle(200, s.conversations.MarkRead)},
			{Method: "POST", Path: "/conversations/{id}/regenerate", Handler: handle(202, s.regenerate)},
			{Method: "POST", Path: "/conversations/{id}/stop", Handler: handle(202, s.stop)},
			{Method: "POST", Path: "/files", Handler: plugin.Raw[wire.FileUpload, wire.File]("json", s.files.Upload)},
			{Method: "GET", Path: "/files/{fileId}", Handler: plugin.Raw[plugin.None, plugin.File]("binary", s.files.Serve)},
			{Method: "GET", Path: "/presets", Handler: handle(200, s.presets.Shared)},
			{Method: "PUT", Path: "/presets", Handler: handle(200, s.presets.Save)},
			{Method: "DELETE", Path: "/presets", Handler: handle(200, s.presets.Delete)},
			{Method: "GET", Path: "/reads", Handler: handle(200, s.conversations.Reads)},
			{Method: "GET", Path: "/tools", Handler: handle(200, s.calls.List)},
		},
	}, nil
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wg.Wait()
}

// mayUse checks that the account may still chat with a model.
func (s *service) mayUse(ctx context.Context, a store.Account, id string) error {
	if !radiance.CloudModel(id) {
		return s.Store.CheckModel(ctx, a, id)
	}
	models, err := s.CloudModels(ctx, a)
	if err == nil {
		_, err = assistant.ChatModel(models, id)
	}
	return err
}

// handle serves a call as a route, answering Chat's own errors.
func handle[In, Out any](status int, call plugin.Call[In, Out]) plugin.Handler {
	return plugin.HandleStatus(status, func(ctx context.Context, a store.Account, in In) (Out, error) {
		out, err := call(ctx, a, in)
		return out, answer(err)
	})
}

// answer is an error as a route answers it: Chat's own with their statuses, others as the assistant's.
func answer(err error) error {
	switch {
	case errors.Is(err, conversations.ErrNoMessage):
		return plugin.InputError(err.Error())
	case errors.Is(err, errImages), errors.Is(err, conversations.ErrBlind):
		return failures.FieldError{Field: "images", Err: err}
	case errors.Is(err, files.ErrFiles), errors.Is(err, files.ErrDocuments):
		return failures.FieldError{Field: "files", Err: err}
	case errors.Is(err, conversations.ErrRunning), errors.Is(err, conversations.ErrIdle), errors.Is(err, conversations.ErrMade):
		return plugin.ConflictError(err.Error())
	case errors.Is(err, sql.ErrNoRows):
		return plugin.Missing(err, wire.NotFound)
	}
	return assistant.Answer(err)
}

func (s *service) finish(ctx context.Context, a store.Account, c wire.Conversation, last *wire.Message, failure error) {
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
	case errors.Is(err, assistant.ErrModel), errors.Is(err, errBlank), errors.Is(err, safety.ErrRefused):
		return err.Error()
	case errors.Is(err, errToolRounds):
		return "Reached the tool-round limit — send a follow-up to continue"
	case errors.Is(err, radiance.ErrUnusable):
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
	case refused != nil && refused.Status == http.StatusBadRequest && answering.TooLong.MatchString(refused.Message):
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
