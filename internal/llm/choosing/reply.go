package choosing

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Ready is the text model an ID names to write with, unless it failed to load and the cloud
// can't write instead (Spare).
func (w Writers) Ready(ctx context.Context, a accounts.Account, id string) (Choice, error) {
	writer, err := w.Model(ctx, a, id)
	if err != nil || writer.State != "failed" {
		return writer, err
	}
	if p := writer.Preset; p != nil && p.FallbackModel != "" {
		if _, err := w.Model(ctx, a, p.FallbackModel); err == nil {
			return writer, nil
		}
	}
	if other, _ := w.Spare(w.Naming(ctx, a, id), a, writer); other.ID == "" {
		err = fmt.Errorf("%w: %s failed to load", ErrModel, w.Name(ctx, writer.ID))
	}
	return writer, err
}

// Write has the chat model an ID names answer an instruction about a text.
func (w Writers) Write(ctx context.Context, a accounts.Account, model, instruction, text string) (string, error) {
	return w.reply(ctx, a, w.card(ctx, a, model), []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: text}})
}

type keptKey struct{}

// Kept has writers' calls made with ctx keep to a Radiance model someone chose, however long it
// takes to load, rather than move to the cloud.
func Kept(ctx context.Context) context.Context { return context.WithValue(ctx, keptKey{}, true) }

// Naming is kept for a Radiance model someone named to write with, and ctx for one Studio chose
// itself, which the browser names in its calls too.
func (w Writers) Naming(ctx context.Context, a accounts.Account, model string) context.Context {
	if model == "" || modelnames.IsCloud(model) {
		return ctx
	}
	if usual, _ := w.TextModel(ctx, a, ""); usual == model {
		return ctx
	}
	if model = w.ModelID(ctx, a, model); model == "" || modelnames.IsCloud(model) {
		return ctx
	}
	return Kept(ctx)
}

// Spare is the cloud model that writes for the account while Radiance's model m isn't ready, and why
// it would: the account's own writer, else Studio's. It is empty where m is kept or the cloud's, or no cloud model the account may use is there and answering.
func (w Writers) Spare(ctx context.Context, a accounts.Account, m Choice) (Choice, statistics.ModelReason) {
	if modelnames.IsCloud(m.ID) || ctx.Value(keptKey{}) != nil || w.Assistant == nil || w.Cloud.Converse == nil || !a.Access.Features["cloudModels"] {
		return Choice{}, ""
	}
	own := w.own(ctx, a)
	if modelnames.IsCloud(own.ID) {
		return own, own.Why
	}
	ctx = WithPreferred(WithAccount(ctx, a), Choice{})
	if id, _ := w.Assistant.For(ctx); modelnames.IsCloud(id) && !w.Assistant.CloudOut(ctx) {
		if usual, err := w.Model(ctx, a, w.Assistant.Named(ctx, id)); err == nil {
			return usual, statistics.ReasonDefault
		}
	}
	return Choice{}, ""
}

// reply answers a writer's messages with m, as the preset that chose it sets it up where one did. Such
// a preset's fallback answers where m fails or refuses, or where m isn't ready and nobody named it.
// Only once neither can does Studio's usual order go on (answer).
func (w Writers) reply(ctx context.Context, a accounts.Account, m Choice, messages []radiance.ChatMessage) (string, error) {
	p := m.Preset
	if p == nil {
		return w.answer(ctx, a, m, messages)
	}
	ctx, done := asking.WithCall(ctx)
	defer done()
	if p.FallbackModel == "" {
		return w.answer(asking.WithPreset(ctx, p), a, m, messages)
	}
	waits := wait
	if !modelnames.IsCloud(m.ID) && ctx.Value(keptKey{}) == nil {
		waits = leave
	}
	reply, err := w.replyOf(asking.WithPreset(ctx, p), m, messages, waits)
	if err == nil || ctx.Err() != nil {
		return reply, err
	}
	backup, ferr := w.Model(ctx, a, p.FallbackModel)
	if ferr == nil {
		slog.Info("A preset's fallback model writes", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", m.ID, "fallback", backup.ID, "error", err)
		var other string
		if other, ferr = w.replyOf(asking.Because(asking.WithPreset(ctx, p.Backup()), backup.ID, statistics.ReasonFallback), backup, sightless(backup.Model, messages), wait); ferr == nil {
			return other, nil
		}
	}
	slog.Warn("A preset's fallback model didn't answer either", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", p.FallbackModel, "error", ferr)
	if errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
		return "", err
	}
	return w.answer(asking.WithPreset(ctx, p), a, m, messages)
}

// sightless is messages as m can read them: without their images where it reads none.
func sightless(m radiance.Model, messages []radiance.ChatMessage) []radiance.ChatMessage {
	if m.Capabilities.ImageInput {
		return messages
	}
	messages = slices.Clone(messages)
	for i := range messages {
		messages[i].Images = nil
	}
	return messages
}

// answer has m answer a writer's messages. A Radiance model that isn't loaded, is slow to begin or
// fails gives way to the cloud (Spare), and is waited for only while the cloud is out or there is
// none, or where the account chose it, up to asking.LoadLimit. Studio's text model answers when m is the account's own writer and is out.
func (w Writers) answer(ctx context.Context, a accounts.Account, m Choice, messages []radiance.ChatMessage) (string, error) {
	ctx, done := asking.WithCall(ctx)
	defer done()
	own := w.own(ctx, a)
	chosen := own.ID == m.ID && own.Why == statistics.ReasonAccount && m.State != "failed"
	for tried := ""; ; {
		other, why := w.Spare(ctx, a, m)
		if other.ID == "" || other.ID == tried {
			break
		}
		if tried == "" {
			first := leave
			if chosen {
				first = patient
			}
			reply, err := w.replyOf(ctx, m, messages, first)
			if err == nil || errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
				return reply, err
			}
			slog.Info("A Radiance text model isn't ready; the cloud writes", "job", asking.Job(ctx), "model", m.ID, "error", err)
		}
		tried = other.ID
		reply, err := w.replyOf(asking.Because(presetFor(ctx, other), other.ID, why), other, sightless(other.Model, messages), wait)
		if err == nil || ctx.Err() != nil || !w.Assistant.Rest(other.ID, err) {
			return reply, err
		}
	}
	reply, err := w.replyOf(ctx, m, messages, wait)
	if errors.Is(err, radiance.ErrRefused) || !w.ownOut(ctx, a, m.ID, err) {
		return reply, err
	}
	usual, uerr := w.TextModel(ctx, a, "")
	if uerr == nil && w.ModelID(ctx, a, usual) == m.ID {
		// The account chose it itself, so Studio's stands in.
		usual, uerr = w.Default(ctx, a, false)
	}
	if uerr != nil || usual == "" || w.ModelID(ctx, a, usual) == m.ID {
		return reply, err
	}
	slog.Warn("The account's own text model is out; the usual one writes", "model", m.ID, "error", err)
	if m, uerr = w.Model(ctx, a, usual); uerr != nil {
		return "", uerr
	}
	return w.replyOf(asking.Because(presetFor(ctx, m), m.ID, statistics.ReasonDefault), m, messages, wait)
}

// presetFor is ctx for a call to m in another's place, set up as the preset that chose m, if one did.
func presetFor(ctx context.Context, m Choice) context.Context {
	if m.Preset == nil {
		return ctx
	}
	return asking.WithPreset(ctx, m.Preset)
}

// patience is how long an answer waits on a Radiance model: leave gives up on one that has to load or
// is slow to begin, patient waits out a load, and wait does too, without limit in the background.
type patience int

const (
	leave patience = iota
	patient
	wait
)

// replyOf is m's own answer, a refusal as radiance.ErrRefused.
func (w Writers) replyOf(ctx context.Context, m Choice, messages []radiance.ChatMessage, waits patience) (string, error) {
	limit := asking.LoadLimit
	switch {
	case modelnames.IsCloud(m.ID):
		limit = CloudWait
	case waits == leave:
		limit = asking.LocalWait
	case waits == wait && radiance.InBackground(ctx):
		limit = 0
	}
	reply, err := asking.Begin(asking.Fit(ctx, m.Model), m.Model, limit, waits == leave, func(ctx context.Context) (radiance.ChatMessage, error) {
		return w.Chat(ctx, m.ID, messages, nil, nil)
	})
	if asking.Declined(radiance.WithoutThinking(reply.Content), err) {
		return "", radiance.ErrRefused
	}
	return reply.Content, err
}

// card is the chat model id, or only its ID where the account isn't granted it: a fallback model
// still writes, unfitted.
func (w Writers) card(ctx context.Context, a accounts.Account, id string) Choice {
	if settings.IsPreset(id) {
		// The account's text model may be a preset, whose fallback writes while its own model can't.
		if own := w.own(ctx, a); own.Named() == id {
			return own
		}
	}
	m, err := w.Model(ctx, a, id)
	if err != nil && m.Preset != nil {
		return Choice{Model: radiance.Model{ID: m.Preset.Model}, Preset: m.Preset}
	}
	if err != nil {
		return Choice{Model: radiance.Model{ID: id}}
	}
	return m
}

// WriteAs has the chat model id answer a writer's messages in a JSON object, read into T and
// checked by check, and says which model wrote it (asking.Write).
func WriteAs[T any](ctx context.Context, w Writers, a accounts.Account, id string, messages []radiance.ChatMessage, check func(*T) string) (answer T, by string, err error) {
	return asking.Write(ctx, messages, w.Asking(ctx, a, id), check)
}

// Asking has the chat model an ID names answer each writer's messages it is given, chosen once for them all.
func (w Writers) Asking(ctx context.Context, a accounts.Account, id string) func(context.Context, []radiance.ChatMessage) (string, error) {
	m := w.card(ctx, a, id)
	return func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return w.reply(ctx, a, m, messages)
	}
}

// LocalModel is the Radiance model, or the preset that chose it by its ID, that writes while the cloud assistant model is out, preferring
// the person's: a resident chat model, or a Radiance away model when it fits in free memory or
// no request is running that loading it could hold up.
func (w Writers) LocalModel(ctx context.Context, a accounts.Account, preferred string) (string, error) {
	models, err := w.Radiance.Catalogue(ctx, w.Models, a)
	if err != nil {
		return "", err
	}
	ctx = WithAccount(ctx, a)
	if model, ok := w.Assistant.Local(ctx, models, preferred, false); ok {
		return w.Assistant.Named(ctx, model), nil
	}
	model, ok := w.Assistant.Local(ctx, models, preferred, true)
	if !ok {
		return "", ErrUnavailable
	}
	// Loading it into free memory holds nothing up; otherwise it waits until nothing runs.
	fleet, err := w.Radiance.FleetLoad(ctx)
	if err != nil || !fleet.Fits(model) && slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool { return !m.Adapter && m.InFlight > 0 }) {
		return "", ErrUnavailable
	}
	return w.Assistant.Named(ctx, model), nil
}

// AskCloud answers a writer's messages with the cloud assistant model; ErrCloudOut while it is out.
func (w Writers) AskCloud(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := w.Assistant.AskCloud(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}

// AskCloudVision answers a writer's messages with the cloud vision model; ErrCloudOut when unset or out.
func (w Writers) AskCloudVision(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := w.Assistant.AskVision(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}
