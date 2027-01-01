package asking

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// ErrUnusable is a writer's reply that failed its check twice.
var ErrUnusable = errors.New("The text model returned an unusable reply")

// errDeclined is a refusal as Write returns it: radiance.ErrRefused, whose words it has, and ErrUnusable, as
// it leaves its caller with nothing to use either.
var errDeclined error = declined{}

type declined struct{}

func (declined) Error() string   { return radiance.ErrRefused.Error() }
func (declined) Unwrap() []error { return []error{radiance.ErrRefused, ErrUnusable} }

// Usable is an answer whose check can ask for a better one yet leave it good enough to use: Write
// returns the latest usable one rather than fail once its second try is spent.
type Usable interface{ Usable() bool }

type writingKey struct{}

type formatKey struct{}

type jsonObjectKey struct{}

// WithJSONObject asks See to request a JSON object when the model advertises grammar
// support (or is a cloud model).
func WithJSONObject(ctx context.Context) context.Context {
	return context.WithValue(ctx, jsonObjectKey{}, true)
}

func wantJSONObject(ctx context.Context) bool {
	return ctx.Value(jsonObjectKey{}) != nil
}

type writeTrace struct {
	model string
}

type writersKey struct{}

// Writers are the models whose answers Write returned under a ctx, each once, in the order they
// first answered.
type Writers struct {
	mu     sync.Mutex
	models []string
}

// WithWriters gathers the models that answer the Write calls made with ctx, for work whose own results can't
// say who wrote it: a chat's call to any plugin's tool. All else reads who wrote from what Write returns.
func WithWriters(ctx context.Context) (context.Context, *Writers) {
	w := &Writers{}
	return context.WithValue(ctx, writersKey{}, w), w
}

func (w *Writers) wrote(model string) {
	if w == nil || model == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if !slices.Contains(w.models, model) {
		w.models = append(w.models, model)
	}
}

// All are the models that answered.
func (w *Writers) All() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.models)
}

// NoteWriter records the model answering a Write call so ErrUnusable can log it.
func NoteWriter(ctx context.Context, id string) {
	if trace, ok := ctx.Value(writingKey{}).(*writeTrace); ok && id != "" {
		trace.model = id
	}
}

// NoteRefused says that model id, the uncensored version of the one asked, takes on a request it refused.
func NoteRefused(ctx context.Context, id string) {
	NoteWriter(ctx, id)
	if c := callOf(ctx); c != nil {
		c.mu.Lock()
		c.now = statistics.ReasonRefused
		c.mu.Unlock()
	}
}

// logged is a check's problem for Studio's log, with the words it matched but without what follows a colon, which
// may be a whole idea or the model's own account of its prompt.
func logged(problem string) string {
	short, _, _ := strings.Cut(problem, ": ")
	return short
}

// Write asks a writer for an answer in a JSON object, read into T, and returns it once check
// passes it. ask sends messages to a chat model of its choice with the ctx it is given, which it
// fits to that model (Fit). check may tidy the answer, and returns why it is unusable or "". An
// unusable reply is asked again once, told why; a second one is ErrUnusable, unless either is still
// Usable, which one whose second try ran out of time is too. A refusal is radiance.ErrRefused at once.
// by is the model that wrote the answer.
func Write[T any](ctx context.Context, messages []radiance.ChatMessage, ask func(context.Context, []radiance.ChatMessage) (string, error), check func(*T) string) (answer T, by string, err error) {
	ctx, done := WithCall(radiance.WithTrace(ctx))
	defer done()
	trace := &writeTrace{}
	ctx = context.WithValue(ctx, writingKey{}, trace)
	messages = slices.Clone(messages)
	writers, _ := ctx.Value(writersKey{}).(*Writers)
	var usable *T
	// usableFrom is the model usable came from, as the second try may be another's.
	usableFrom := ""
	for attempt := range 2 {
		reply, err := ask(ctx, messages)
		declined := Declined(radiance.WithoutThinking(reply), err)
		if usable != nil && (declined || err != nil) && !errors.Is(ctx.Err(), context.Canceled) {
			slog.Info("A text model's first reply is used, as its second try failed", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model, "error", err)
			writers.wrote(usableFrom)
			return *usable, usableFrom, nil
		}
		// A cloud model's refusal has already tried its uncensored version (WithUncensored), so one
		// that reaches here is final.
		if declined {
			slog.Warn("A text model refused a request", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model, "error", err)
			return answer, "", errDeclined
		}
		if err != nil {
			return answer, "", err
		}
		cleaned := radiance.WithoutThinking(reply)
		answer = *new(T)
		problem := "Your reply held no JSON object."
		if ReplyJSON(cleaned, &answer) == nil {
			problem = check(&answer)
		}
		if problem == "" {
			if attempt > 0 {
				slog.Info("A text model needed a second try", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model)
			}
			writers.wrote(trace.model)
			return answer, trace.model, nil
		}
		if u, ok := any(answer).(Usable); ok && u.Usable() {
			// The later try is the better one unless it says otherwise.
			later, ok := any(answer).(interface{ Below(T) bool })
			if kept := answer; usable == nil || !ok || !later.Below(*usable) {
				usable, usableFrom = &kept, trace.model
			}
		}
		if attempt == 1 && usable != nil {
			slog.Info("A text model's reply is used despite its check", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model, "problem", logged(problem))
			writers.wrote(usableFrom)
			return *usable, usableFrom, nil
		}
		if attempt == 1 {
			slog.Warn("A text model returned an unusable reply twice", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model, "problem", logged(problem),
				"length", len(reply))
			return answer, "", ErrUnusable
		}
		fields, cut := shape(cleaned)
		slog.Info("A text model's first reply was sent back", "job", Job(ctx), "trace", radiance.Trace(ctx), "model", trace.model, "problem", logged(problem),
			"fields", fields, "length", len(cleaned), "cutShort", cut)
		messages = append(messages, radiance.ChatMessage{Role: "assistant", Content: cleaned},
			radiance.ChatMessage{Role: "user", Content: problem + " Reply again with only the JSON object asked for."})
	}
	return answer, trace.model, nil
}

// Fit readies a writer's ctx (Write) for model m: m answers without reasoning first where its card
// or gateway entry has a reasoning setting, and in a JSON object where it offers that
// (ReplyFormat). Cloud models get both hints even when their gateway alias omits parameter lists,
// while local Radiance models only receive hints their card advertises. A preset that chose m
// (WithPreset) sets how hard it thinks instead, in any call; other calls' ctx is returned as it is.
func Fit(ctx context.Context, m radiance.Model) context.Context {
	cloud := modelnames.IsCloud(m.ID)
	effort := presetEffort(ctx, m.ID)
	if effort != "" && (m.Capabilities.Reasoning || cloud) {
		ctx = WithReasoningEffort(ctx, effort)
	}
	if ctx.Value(writingKey{}) == nil {
		return ctx
	}
	NoteWriter(ctx, m.ID)
	if effort == "" && (m.Capabilities.Reasoning || cloud) {
		ctx = WithReasoningEffort(ctx, "none")
	}
	if m.Capabilities.Grammar || cloud {
		ctx = context.WithValue(ctx, formatKey{}, true)
	}
	return ctx
}

// FitTo is Fit for the model id names among models, or for a cloud model ID not listed there;
// local models not in models leave ctx as it is.
func FitTo(ctx context.Context, models []radiance.Model, id string) context.Context {
	if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == id }); i >= 0 {
		return Fit(ctx, models[i])
	}
	if modelnames.IsCloud(id) {
		return Fit(ctx, radiance.Model{ID: id})
	}
	NoteWriter(ctx, id)
	return ctx
}

// ReplyFormat is the response_format of chat calls made with ctx: a JSON object where Fit found
// the model offers one, else nil.
func ReplyFormat(ctx context.Context) any {
	if ctx.Value(formatKey{}) == nil {
		return nil
	}
	return map[string]string{"type": "json_object"}
}
