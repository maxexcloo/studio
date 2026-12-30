// Package chat is Studio's conversations. The writing its text models do for other screens is
// internal/assistant's, part of every Studio, which Chat writes with too.
//
// Of Taste, Chat follows the Always and Never rules, and the rest only once Chats is turned on in
// Taste. Chat has no image model selector.
//
// Its parts are packages of their own, which this one makes and gives their routes, tools and tasks. Each
// imports only those before it, which TestPartsImportOnlyThoseBefore checks: wire, migrations, files,
// conversations, presets, calls, origin, writer, briefing, answering, generate and turn. What a text model is
// told and asked for is writer's, briefing's and answering's, apart from storage, tools and turns.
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
	"github.com/maxexcloo/studio/internal/plugins/chat/generate"
	"github.com/maxexcloo/studio/internal/plugins/chat/migrations"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/presets"
	"github.com/maxexcloo/studio/internal/plugins/chat/turn"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store"
)

type Plugin struct{}

func (Plugin) Description() string {
	return "Talks with models that make and edit media."
}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Chat has no plugin settings")
	}
	// This assistant is Chat's own, for its writing alone: the core's runs everything in the background.
	a := assistant.New(deps)
	files := files.New(a)
	conversations := conversations.New(a, files)
	presets := presets.New(a)
	calls := calls.New(a, conversations)
	origin := origin.New(a, conversations, files)
	writer := writer.New(a, conversations)
	turns := turn.New(a, turn.Parts{Files: files, Conversations: conversations, Calls: calls, Origin: origin, Writer: writer,
		Briefing: briefing.New(a), Answering: answering.New(a, conversations), Generate: generate.New(a, conversations, calls, writer)})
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
	case errors.Is(err, turn.ErrImages), errors.Is(err, conversations.ErrBlind):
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
