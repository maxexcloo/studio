package assistant

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/tools"
)

var ErrReply = asking.ErrUnusable

// assistantModel is the text model the assistant writes with, unless it failed to load and the cloud
// can't write instead (spare).
func (s *Service) assistantModel(ctx context.Context, a accounts.Account, id string) (choosing.Choice, error) {
	writer, err := s.Model(ctx, a, id)
	if err != nil || writer.State != "failed" {
		return writer, err
	}
	if p := writer.Preset; p != nil && p.FallbackModel != "" {
		if _, err := s.Model(ctx, a, p.FallbackModel); err == nil {
			return writer, nil
		}
	}
	if other, _ := s.spare(s.named(ctx, a, id), a, writer); other.ID == "" {
		err = fmt.Errorf("%w: %s failed to load", ErrModel, s.ModelName(ctx, writer.ID))
	}
	return writer, err
}

func (s *Service) Write(ctx context.Context, a accounts.Account, model, instruction, text string) (string, error) {
	return s.reply(ctx, a, s.card(ctx, a, model), []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: text}})
}

type keptKey struct{}

// Kept has writers' calls made with ctx keep to a Radiance model someone chose, however long it
// takes to load, rather than move to the cloud.
func Kept(ctx context.Context) context.Context { return context.WithValue(ctx, keptKey{}, true) }

// named is kept for a Radiance model someone named to write with, and ctx for one Studio chose
// itself, which the browser names in its calls too.
func (s *Service) named(ctx context.Context, a accounts.Account, model string) context.Context {
	if model == "" || modelnames.IsCloud(model) {
		return ctx
	}
	if usual, _ := s.TextModel(ctx, a, ""); usual == model {
		return ctx
	}
	if model = s.modelID(ctx, a, model); model == "" || modelnames.IsCloud(model) {
		return ctx
	}
	return Kept(ctx)
}

// spare is the cloud model that writes for the account while Radiance's model m isn't ready, and why
// it would: the account's own writer, else Studio's. It is empty where m is kept or the cloud's, or no cloud model the account may use is there and answering.
func (s *Service) spare(ctx context.Context, a accounts.Account, m choosing.Choice) (choosing.Choice, statistics.ModelReason) {
	if modelnames.IsCloud(m.ID) || ctx.Value(keptKey{}) != nil || s.Assistant == nil || s.Cloud == nil || s.Cloud.Converse == nil || !a.Access.Features["cloudModels"] {
		return choosing.Choice{}, ""
	}
	own := s.OwnWriter(ctx, a)
	if modelnames.IsCloud(own.ID) {
		return own, own.Why
	}
	ctx = choosing.WithPreferred(choosing.WithAccount(ctx, a), choosing.Choice{})
	if id, _ := s.Assistant.For(ctx); modelnames.IsCloud(id) && !s.Assistant.CloudOut(ctx) {
		if usual, err := s.Model(ctx, a, s.Assistant.Named(ctx, id)); err == nil {
			return usual, statistics.ReasonDefault
		}
	}
	return choosing.Choice{}, ""
}

// reply answers a writer's messages with m, as the preset that chose it sets it up where one did. Such
// a preset's fallback answers where m fails or refuses, or where m isn't ready and nobody named it.
// Only once neither can does Studio's usual order go on (answer).
func (s *Service) reply(ctx context.Context, a accounts.Account, m choosing.Choice, messages []radiance.ChatMessage) (string, error) {
	p := m.Preset
	if p == nil {
		return s.answer(ctx, a, m, messages)
	}
	ctx, done := asking.WithCall(ctx)
	defer done()
	if p.FallbackModel == "" {
		return s.answer(asking.WithPreset(ctx, p), a, m, messages)
	}
	waits := wait
	if !modelnames.IsCloud(m.ID) && ctx.Value(keptKey{}) == nil {
		waits = leave
	}
	reply, err := s.replyOf(asking.WithPreset(ctx, p), m, messages, waits)
	if err == nil || ctx.Err() != nil {
		return reply, err
	}
	backup, ferr := s.Model(ctx, a, p.FallbackModel)
	if ferr == nil {
		slog.Info("A preset's fallback model writes", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", m.ID, "fallback", backup.ID, "error", err)
		var other string
		if other, ferr = s.replyOf(asking.Because(asking.WithPreset(ctx, p.Backup()), backup.ID, statistics.ReasonFallback), backup, sightless(backup.Model, messages), wait); ferr == nil {
			return other, nil
		}
	}
	slog.Warn("A preset's fallback model didn't answer either", "job", asking.Job(ctx), "trace", radiance.Trace(ctx), "model", p.FallbackModel, "error", ferr)
	if errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
		return "", err
	}
	return s.answer(asking.WithPreset(ctx, p), a, m, messages)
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
// fails gives way to the cloud (spare), and is waited for only while the cloud is out or there is
// none, or where the account chose it, up to asking.LoadLimit. Studio's text model answers when m is the account's own writer and is out.
func (s *Service) answer(ctx context.Context, a accounts.Account, m choosing.Choice, messages []radiance.ChatMessage) (string, error) {
	ctx, done := asking.WithCall(ctx)
	defer done()
	own := s.OwnWriter(ctx, a)
	chosen := own.ID == m.ID && own.Why == statistics.ReasonAccount && m.State != "failed"
	for tried := ""; ; {
		other, why := s.spare(ctx, a, m)
		if other.ID == "" || other.ID == tried {
			break
		}
		if tried == "" {
			first := leave
			if chosen {
				first = patient
			}
			reply, err := s.replyOf(ctx, m, messages, first)
			if err == nil || errors.Is(err, radiance.ErrRefused) || ctx.Err() != nil {
				return reply, err
			}
			slog.Info("A Radiance text model isn't ready; the cloud writes", "job", asking.Job(ctx), "model", m.ID, "error", err)
		}
		tried = other.ID
		reply, err := s.replyOf(asking.Because(presetFor(ctx, other), other.ID, why), other, sightless(other.Model, messages), wait)
		if err == nil || ctx.Err() != nil || !s.Assistant.Rest(other.ID, err) {
			return reply, err
		}
	}
	reply, err := s.replyOf(ctx, m, messages, wait)
	if errors.Is(err, radiance.ErrRefused) || !s.OwnWriterOut(ctx, a, m.ID, err) {
		return reply, err
	}
	usual, uerr := s.TextModel(ctx, a, "")
	if uerr == nil && s.modelID(ctx, a, usual) == m.ID {
		// The account chose it itself, so Studio's stands in.
		usual, uerr = tools.StudioText(ctx, s.Services, a)
	}
	if uerr != nil || usual == "" || s.modelID(ctx, a, usual) == m.ID {
		return reply, err
	}
	slog.Warn("The account's own text model is out; the usual one writes", "model", m.ID, "error", err)
	if m, uerr = s.Model(ctx, a, usual); uerr != nil {
		return "", uerr
	}
	return s.replyOf(asking.Because(presetFor(ctx, m), m.ID, statistics.ReasonDefault), m, messages, wait)
}

// presetFor is ctx for a call to m in another's place, set up as the preset that chose m, if one did.
func presetFor(ctx context.Context, m choosing.Choice) context.Context {
	if m.Preset == nil {
		return ctx
	}
	return asking.WithPreset(ctx, m.Preset)
}

// patience is how long an answer waits on a Radiance model: leave gives up on one that has to load or
// is slow to begin, patient waits out a load, and wait does too, without limit in the background.
type patience int

// replyOf is m's own answer, a refusal as radiance.ErrRefused.
func (s *Service) replyOf(ctx context.Context, m choosing.Choice, messages []radiance.ChatMessage, waits patience) (string, error) {
	limit := asking.LoadLimit
	switch {
	case modelnames.IsCloud(m.ID):
		limit = choosing.CloudWait
	case waits == leave:
		limit = asking.LocalWait
	case waits == wait && radiance.InBackground(ctx):
		limit = 0
	}
	reply, err := asking.Begin(asking.Fit(ctx, m.Model), m.Model, limit, waits == leave, func(ctx context.Context) (radiance.ChatMessage, error) {
		return s.Chat(ctx, m.ID, messages, nil, nil)
	})
	if asking.Declined(radiance.WithoutThinking(reply.Content), err) {
		return "", radiance.ErrRefused
	}
	return reply.Content, err
}

// card is the chat model id, or only its ID where the account isn't granted it: a fallback model
// still writes, unfitted.
func (s *Service) card(ctx context.Context, a accounts.Account, id string) choosing.Choice {
	if settings.IsPreset(id) {
		// The account's text model may be a preset, whose fallback writes while its own model can't.
		if own := s.OwnWriter(ctx, a); own.Named() == id {
			return own
		}
	}
	m, err := s.Model(ctx, a, id)
	if err != nil && m.Preset != nil {
		return choosing.Choice{Model: radiance.Model{ID: m.Preset.Model}, Preset: m.Preset}
	}
	if err != nil {
		return choosing.Choice{Model: radiance.Model{ID: id}}
	}
	return m
}

// WriteAs has the chat model id answer a writer's messages in a JSON object, read into T and
// checked by check (asking.Write).
func WriteAs[T any](ctx context.Context, s *Service, a accounts.Account, id string, messages []radiance.ChatMessage, check func(*T) string) (T, error) {
	m := s.card(ctx, a, id)
	return asking.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.reply(ctx, a, m, messages)
	}, check)
}

// LocalModel is the Radiance model, or the preset that chose it by its ID, that writes while the cloud assistant model is out, preferring
// the person's: a resident chat model, or a Radiance away model when it fits in free memory or
// no request is running that loading it could hold up.
func (s *Service) LocalModel(ctx context.Context, a accounts.Account, preferred string) (string, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", err
	}
	ctx = choosing.WithAccount(ctx, a)
	if model, ok := s.Assistant.Local(ctx, models, preferred, false); ok {
		return s.Assistant.Named(ctx, model), nil
	}
	model, ok := s.Assistant.Local(ctx, models, preferred, true)
	if !ok {
		return "", ErrUnavailable
	}
	// Loading it into free memory holds nothing up; otherwise it waits until nothing runs.
	fleet, err := s.Radiance.FleetLoad(ctx)
	if err != nil || !fleet.Fits(model) && slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool { return !m.Adapter && m.InFlight > 0 }) {
		return "", ErrUnavailable
	}
	return s.Assistant.Named(ctx, model), nil
}

func Written(a accounts.Account, instruction, text string) []radiance.ChatMessage {
	return []radiance.ChatMessage{{Role: "system", Content: instruction + "\n" + prompts.Lines(prompts.Content(a.Access.Features["uncensoredModels"]), prompts.AmericanEnglish)}, {Role: "user", Content: text}}
}

// Generation returns what Studio can send to a Radiance generation model the account may use.
func (s *Service) Generation(ctx context.Context, models []radiance.Model, id string) (capability.Set, error) {
	c, ok, err := modelrecords.Generation(ctx, s.Store, s.Cloud, models, id)
	if err == nil && !ok {
		err = ErrGeneration
	}
	return c, err
}

// away says the call's assistant model is the away one, which preloads may load and write with.
func (s *Service) away(ctx context.Context) bool {
	_, away := s.Assistant.For(ctx)
	return away
}

// ErrCloudOut is a cloud assistant model that is out or not set, so a Radiance model writes.
var ErrCloudOut = errors.New("the cloud assistant model is out")

// AskCloud answers a writer's messages with the cloud assistant model; ErrCloudOut while it is out.
func (s *Service) AskCloud(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := s.Assistant.AskCloud(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}

// askCloudVision answers a writer's messages with the cloud vision model; ErrCloudOut when unset or out.
func (s *Service) askCloudVision(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
	reply, ok, err := s.Assistant.AskVision(ctx, messages)
	if err == nil && !ok {
		err = ErrCloudOut
	}
	return reply, err
}
