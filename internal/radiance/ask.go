package radiance

import (
	"cmp"
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/modelnames"
)

// Server is where a text model is asked: Radiance or a cloud gateway, as a Client reaches them.
type Server interface {
	Chat(ctx context.Context, model string, messages []ChatMessage, tools []ChatTool, set ChatSettings, delta func(string)) (ChatMessage, error)
	Vision(ctx context.Context, model, instruction string, images []string, set ChatSettings) (ChatMessage, error)
	// Card is a model's card, empty where it isn't listed.
	Card(ctx context.Context, model string) (Model, error)
	IsGateway() bool
}

// Ask has model answer messages on server for ctx's job, as its preset, sampling, effort and format set the
// request up, streaming the reply's text to delta. A reply nobody reads as it comes (a nil delta) is asked for
// again once when its model made way for another, or it was cut short (Whole).
func Ask(ctx context.Context, server Server, model string, messages []ChatMessage, tools []ChatTool, delta func(string)) (ChatMessage, error) {
	ctx, done := asking(ctx, server, model)
	defer done()
	once := func(ctx context.Context) (ChatMessage, error) {
		return stepped(ctx, server, model, func(ctx context.Context) (ChatMessage, error) {
			return ask(ctx, server, model, messages, tools, delta)
		})
	}
	if delta != nil {
		return once(ctx)
	}
	unwatched := func(ctx context.Context) (ChatMessage, error) { return whole(ctx, model, once) }
	// Whoever asks a gateway sees first whether its model only thought, and asks for the whole reply itself.
	if server.IsGateway() {
		return unwatched(ctx)
	}
	return Whole(ctx, model, unwatched)
}

func ask(ctx context.Context, server Server, model string, messages []ChatMessage, tools []ChatTool, delta func(string)) (ChatMessage, error) {
	noteWriterModel(ctx, model)
	ctx, messages = Prepared(ctx, known(server, model), messages)
	set := ChatSettings{MaxTokens: Room(ctx, cmp.Or(MaxTokens(ctx), usualRoom+thinkingRoom[ReasoningEffort(ctx)])), Temperature: Temperature(ctx), TopP: TopP(ctx),
		Effort: ReasoningEffort(ctx), Priority: priority(ctx)}
	if set.MaxTokens == uncapped {
		set.MaxTokens = 0
	}
	if ReplyFormat(ctx) != nil {
		set.Format = JSONObject
	}
	return server.Chat(ctx, model, messages, tools, set, delta)
}

// See reads images with a vision chat model on server, replying within its job's cap.
func See(ctx context.Context, server Server, model, instruction string, images []string) (string, error) {
	ctx, done := asking(ctx, server, model)
	defer done()
	ctx = WithReasoningEffort(ctx, cmp.Or(presetEffort(ctx, known(server, model)), "none"))
	once := func(ctx context.Context) (ChatMessage, error) {
		return stepped(ctx, server, model, func(ctx context.Context) (ChatMessage, error) { return see(ctx, server, model, instruction, images) })
	}
	reply, err := Whole(ctx, model, func(ctx context.Context) (ChatMessage, error) { return whole(ctx, model, once) })
	return reply.Content, err
}

func see(ctx context.Context, server Server, model, instruction string, images []string) (ChatMessage, error) {
	ctx, prepared := Prepared(ctx, known(server, model), []ChatMessage{{Role: "user", Content: instruction}})
	// Only sampling set on ctx (WithSampling) is sent, not the job's own temperature.
	sampled, _ := ctx.Value(samplingKey{}).(sampling)
	set := ChatSettings{MaxTokens: Room(ctx, cmp.Or(MaxTokens(ctx), 400)), Temperature: sampled.temperature, TopP: sampled.topP, Effort: ReasoningEffort(ctx), Priority: priority(ctx)}
	switch {
	case ReplyFormat(ctx) != nil:
		set.Format = JSONObject
	case wantJSONObject(ctx):
		set.Format = JSONObjectIfOffered
	}
	return server.Vision(ctx, model, prepared[0].Content, images, set)
}

// whole is the reply once brings, asked for again once where its model made way for another, and ErrCutShort where
// it came only in part.
func whole(ctx context.Context, model string, once func(context.Context) (ChatMessage, error)) (ChatMessage, error) {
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

// priority is a chat call's place in Radiance's queue: background work below what people wait for.
func priority(ctx context.Context) int {
	if ctx.Value(backgroundKey{}) != nil {
		return -1
	}
	return 0
}

// resends reports whether to ask for a whole reply again at once because its model made way for
// another. Background work waits its turn again instead (Busy).
func resends(ctx context.Context, model string, err error) bool {
	if !MadeWay(err) || InBackground(ctx) || ctx.Err() != nil {
		return false
	}
	slog.Info("A text model made way for another; its reply is asked for again", "job", Job(ctx), "trace", Trace(ctx), "model", model)
	return true
}
