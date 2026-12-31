// Package chat is Studio's conversations. The writing its text models do for other screens is
// internal/assistant's, part of every Studio, which Chat writes with too.
//
// Of Taste, Chat follows the Always and Never rules, and the rest only once Chats is turned on in
// Taste. Chat has no image model selector.
//
// Its parts are packages of their own, which this one makes and gives their routes, tools and tasks. Each
// imports only those before it, which TestPartsImportOnlyThoseBefore checks:
//
//   - wire: what the routes and events send and take.
//   - migrations: Chat's schema changes.
//   - files: the files messages attach, and how a model reads them.
//   - conversations: what is stored of conversations and messages, and what a running reply shows on one.
//   - presets: what a chat can start from, and the tool that changes it.
//   - calls: the tools a model is offered, those only Chat has, and what is checked in a call before it runs.
//   - origin: what Chat tells the rest of Studio, and what a chat asked for and made.
//   - promptlist: the prompts a generate call lists, and which repeat or lean on others.
//   - writer: all that text models write but a reply, such as titles, next messages, summaries and new words for prompts that repeat.
//   - briefing: a reply's instructions and what goes with them, and how much of the thread fits.
//   - answering: getting a reply out of a model, waiting for it and trying again.
//   - runner: running tool calls, queueing a generate call's prompts one by one and naming its run.
//   - turn: a turn from the person's message to its saved reply: starting, steering, stopping and resuming.
//
// Most of what a text model is told is writer's, briefing's and answering's, which know none of Chat's storage,
// tools or turns. The rest sits with what it speaks of: tools' descriptions and Chat's own calls' results in calls,
// what a call that was cut short or had prompts turned down hears in runner, a message Studio withheld in turn
// (prompt.go), an attached file's text in files, and the direction other writers are given in origin.
package chat

import (
	"context"
	"database/sql"
	"errors"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/presets"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	"github.com/maxexcloo/studio/internal/plugins/chat/turn"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type Plugin struct{}

func (Plugin) Description() string {
	return "Talks with models that make and edit media."
}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

// References are where Chat's tables name models.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "chat_conversations", Column: "model"},
		{Kind: "model", Table: "chat_conversations", Column: "fallback_model"},
	}
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Chat has no plugin settings")
	}
	// This assistant is Chat's own, for its writing alone: the core's runs everything in the background.
	a := assistant.New(deps)
	files := files.New(a)
	conversations := conversations.New(a)
	presets := presets.New(a)
	calls := calls.New(a, conversations)
	origin := origin.New(a, conversations, files)
	writer := writer.New(a, conversations)
	turns := turn.New(a, turn.Parts{Files: files, Conversations: conversations, Calls: calls, Origin: origin, Writer: writer,
		Briefing: briefing.New(a), Answering: answering.New(a, conversations), Runner: runner.New(a, conversations, calls, writer)})
	return plugin.Contribution{
		Migrations: migrations.Files, Tools: map[string]plugin.Tool{"chat_presets": presets.Tool()},
		Offers: domains.Offers{Chats: origin},
		Tasks:  []func(context.Context){turns.Shutdown, turns.Resume, files.Tidy},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/conversations", Handler: handle(200, conversations.List)},
			{Method: "POST", Path: "/conversations", Handler: handle(201, turns.Create)},
			{Method: "GET", Path: "/conversations/{id}", Handler: handle(200, conversations.Open)},
			{Method: "PUT", Path: "/conversations/{id}", Handler: handle(200, conversations.Edit)},
			{Method: "DELETE", Path: "/conversations/{id}", Handler: handle(200, conversations.Delete)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/run", Handler: handle(202, turns.Run)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/allow", Handler: handle(202, turns.Allow)},
			{Method: "PUT", Path: "/conversations/{id}/draft", Handler: handle(200, conversations.SetUnsent)},
			{Method: "POST", Path: "/conversations/{id}/fork", Handler: handle(201, conversations.Fork)},
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: handle(202, turns.Start)},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(202, turns.Resend)},
			{Method: "DELETE", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(200, conversations.Remove)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/steer", Handler: handle(202, turns.Steer)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/version", Handler: handle(200, conversations.Version)},
			{Method: "PUT", Path: "/conversations/{id}/read", Handler: handle(200, conversations.MarkRead)},
			{Method: "POST", Path: "/conversations/{id}/regenerate", Handler: handle(202, turns.Regenerate)},
			{Method: "POST", Path: "/conversations/{id}/stop", Handler: handle(202, turns.Stop)},
			{Method: "POST", Path: "/conversations/{id}/summary", Handler: handle(200, turns.Summarise)},
			{Method: "POST", Path: "/files", Handler: plugin.Raw[wire.FileUpload, wire.File]("json", files.Upload)},
			{Method: "GET", Path: "/files/{fileId}", Handler: plugin.Raw[plugin.None, plugin.File]("binary", files.Serve)},
			{Method: "GET", Path: "/presets", Handler: handle(200, presets.Shared)},
			{Method: "PUT", Path: "/presets", Handler: handle(200, presets.Save)},
			{Method: "DELETE", Path: "/presets", Handler: handle(200, presets.Delete)},
			{Method: "GET", Path: "/reads", Handler: handle(200, conversations.Reads)},
			{Method: "GET", Path: "/tools", Handler: handle(200, calls.List)},
		},
	}, nil
}

// handle serves a call as a route, answering Chat's own errors.
func handle[In, Out any](status int, call plugin.Call[In, Out]) plugin.Handler {
	return plugin.HandleStatus(status, func(ctx context.Context, a accounts.Account, in In) (Out, error) {
		out, err := call(ctx, a, in)
		return out, answer(err)
	})
}

// answer is an error as a route answers it: Chat's own with their statuses, others as the assistant's.
func answer(err error) error {
	switch {
	case errors.Is(err, conversations.ErrNoMessage):
		return plugin.InputError(err.Error())
	case errors.Is(err, turn.ErrImages), errors.Is(err, conversations.ErrBlind):
		return failures.FieldError{Field: "images", Err: err}
	case errors.Is(err, files.ErrFiles), errors.Is(err, files.ErrGone), errors.Is(err, files.ErrDocuments):
		return failures.FieldError{Field: "files", Err: err}
	case errors.Is(err, conversations.ErrRunning), errors.Is(err, conversations.ErrIdle), errors.Is(err, conversations.ErrMade):
		return plugin.ConflictError(err.Error())
	case errors.Is(err, sql.ErrNoRows):
		return plugin.Missing(err, wire.NotFound)
	}
	return assistant.Answer(err)
}
