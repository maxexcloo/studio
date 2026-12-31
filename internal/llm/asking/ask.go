// Package asking is one question to a text model and the answer to it: how freely and at what length a job is
// written, the preset, sampling and reasoning it is asked with, the reply's JSON read, checked and asked for
// again, how long to wait for it to begin, whether it is a refusal, and how the call is counted.
//
// Which model is asked is choosing's, and so is turning to another. What a job says to a model stays with that job.
// Like all of internal/llm it knows no plugin, queue, route or tool.
package asking

import (
	"cmp"
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Server is where a text model is asked: Radiance or a cloud gateway, as a Client reaches them.
type Server interface {
	Chat(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, set radiance.ChatSettings, delta func(string)) (radiance.ChatMessage, error)
	Vision(ctx context.Context, model, instruction string, images []string, set radiance.ChatSettings) (radiance.ChatMessage, error)
	// Card is a model's card, empty where it isn't listed.
	Card(ctx context.Context, model string) (radiance.Model, error)
	IsGateway() bool
}

// Ask has model answer messages on server for ctx's job, as its preset, sampling, effort and format set the
// request up, streaming the reply's text to delta. A reply nobody reads as it comes (a nil delta) is asked for
// again once when its model made way for another, or it was cut short (Whole).
func Ask(ctx context.Context, server Server, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
	ctx, done := asking(ctx, server, model)
	defer done()
	once := func(ctx context.Context) (radiance.ChatMessage, error) {
		return stepped(ctx, server, model, func(ctx context.Context) (radiance.ChatMessage, error) {
			return ask(ctx, server, model, messages, tools, delta)
		})
	}
	if delta != nil {
		return once(ctx)
	}
	unwatched := func(ctx context.Context) (radiance.ChatMessage, error) { return whole(ctx, model, once) }
	// Whoever asks a gateway sees first whether its model only thought, and asks for the whole reply itself.
	if server.IsGateway() {
		return unwatched(ctx)
	}
	return Whole(ctx, model, unwatched)
}

func ask(ctx context.Context, server Server, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
	NoteWriter(ctx, model)
	ctx, messages = Prepared(ctx, known(server, model), messages)
	set := radiance.ChatSettings{MaxTokens: Room(ctx, cmp.Or(MaxTokens(ctx), usualRoom+thinkingRoom[ReasoningEffort(ctx)])), Temperature: Temperature(ctx), TopP: TopP(ctx),
		Effort: ReasoningEffort(ctx), Priority: radiance.Priority(ctx)}
	if set.MaxTokens == uncapped {
		set.MaxTokens = 0
	}
	if ReplyFormat(ctx) != nil {
		set.Format = radiance.JSONObject
	}
	return server.Chat(ctx, model, messages, tools, set, delta)
}

// See reads images with a vision chat model on server, replying within its job's cap.
func See(ctx context.Context, server Server, model, instruction string, images []string) (string, error) {
	ctx, done := asking(ctx, server, model)
	defer done()
	ctx = WithReasoningEffort(ctx, cmp.Or(presetEffort(ctx, known(server, model)), "none"))
	once := func(ctx context.Context) (radiance.ChatMessage, error) {
		return stepped(ctx, server, model, func(ctx context.Context) (radiance.ChatMessage, error) {
			return see(ctx, server, model, instruction, images)
		})
	}
	reply, err := Whole(ctx, model, func(ctx context.Context) (radiance.ChatMessage, error) { return whole(ctx, model, once) })
	return reply.Content, err
}

func see(ctx context.Context, server Server, model, instruction string, images []string) (radiance.ChatMessage, error) {
	ctx, prepared := Prepared(ctx, known(server, model), []radiance.ChatMessage{{Role: "user", Content: instruction}})
	set := radiance.ChatSettings{MaxTokens: Room(ctx, cmp.Or(MaxTokens(ctx), 400)), Temperature: Temperature(ctx), TopP: TopP(ctx), Effort: ReasoningEffort(ctx), Priority: radiance.Priority(ctx)}
	switch {
	case ReplyFormat(ctx) != nil:
		set.Format = radiance.JSONObject
	case wantJSONObject(ctx):
		set.Format = radiance.JSONObjectIfOffered
	}
	return server.Vision(ctx, model, prepared[0].Content, images, set)
}

// whole is the reply once brings, asked for again once where its model made way for another, and ErrCutShort where
// it came only in part.
func whole(ctx context.Context, model string, once func(context.Context) (radiance.ChatMessage, error)) (radiance.ChatMessage, error) {
	reply, err := once(ctx)
	if resends(ctx, model, err) {
		reply, err = once(ctx)
	}
	return reply, cutShort(reply, err)
}

// asking starts or joins ctx's call. A gateway is asked by a model's own name there, so whoever
// asks it says why (Asking).
func asking(ctx context.Context, server Server, model string) (context.Context, func()) {
	if server.IsGateway() {
		return WithCall(ctx)
	}
	return Asking(ctx, model)
}

// known is model as Studio names it: a gateway is asked by the model's own name there.
func known(server Server, model string) string {
	if server.IsGateway() {
		return modelnames.CloudID(model)
	}
	return model
}

// resends reports whether to ask for a whole reply again at once because its model made way for
// another. Background work waits its turn again instead (radiance.Busy).
func resends(ctx context.Context, model string, err error) bool {
	if !radiance.MadeWay(err) || radiance.InBackground(ctx) || ctx.Err() != nil {
		return false
	}
	slog.Info("A text model made way for another; its reply is asked for again", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", model)
	return true
}
