package choosing

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Look asks about images: a cloud model that reads them (AskVision), else a Radiance one (LocalVision);
// ErrNoVision without either.
func (w Writers) Look(ctx context.Context, a accounts.Account, instruction string, images []string) (string, error) {
	reply, ok, err := w.LookCloud(ctx, instruction, images)
	if err != nil || ok {
		return reply, err
	}
	return w.LookLocal(ctx, a, instruction, images)
}

// LookCloud is Look's cloud half; ok is false where no cloud model can answer now.
func (w Writers) LookCloud(ctx context.Context, instruction string, images []string) (reply string, ok bool, err error) {
	return w.Assistant.AskVision(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: images}})
}

// LookLocal is Look's Radiance half: the assistant's vision model there, as the preset that chose it sets it up
// where one did.
func (w Writers) LookLocal(ctx context.Context, a accounts.Account, instruction string, images []string) (string, error) {
	models, err := w.Radiance.Catalogue(ctx, w.Models, a)
	if err != nil {
		return "", err
	}
	model, found := w.Assistant.LocalVision(ctx, models, true)
	if !found {
		return "", ErrNoVision
	}
	return w.Assistant.AsPreset(ctx, model, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: images}}, func(ctx context.Context) (string, error) {
		return asking.See(ctx, w.Radiance, model, instruction, images)
	})
}

// AnswerSeeing answers messages that hold a picture with a model that reads images: the cloud vision
// model, else a resident Radiance one. It is ErrNoModel without either, or where the latter fails,
// as a text writer then takes over.
func (a *Assistant) AnswerSeeing(ctx context.Context, client *radiance.Client, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	if reply, ok, err := a.AskVision(ctx, messages); err != nil || ok {
		return reply, err
	}
	model, ok := a.LocalVision(ctx, models, false)
	if !ok {
		return "", ErrNoModel
	}
	reply, err := a.answerWith(ctx, client, models, model, messages)
	if err != nil {
		slog.Warn("A model that reads images failed; a text writer takes over", "model", model, "error", err)
		return "", ErrNoModel
	}
	return reply, nil
}

// AnswerLocal answers with a Radiance text model alone, but for the fallback of a preset that chose it.
func (a *Assistant) AnswerLocal(ctx context.Context, client *radiance.Client, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	model, ok := a.Local(ctx, models, "", false)
	if !ok {
		return "", ErrNoModel
	}
	return a.answerWith(ctx, client, models, model, messages)
}

func (a *Assistant) answerWith(ctx context.Context, client *radiance.Client, models []radiance.Model, model string, messages []radiance.ChatMessage) (string, error) {
	return a.AsPreset(ctx, model, messages, func(ctx context.Context) (string, error) {
		reply, err := asking.Ask(asking.FitTo(ctx, models, model), client, model, messages, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	})
}

// AnswerFrom is Answer with the cloud assistant model, else a chat model open among Radiance's models, a want of
// one as asking.ErrUnusable.
func (a *Assistant) AnswerFrom(ctx context.Context, client *radiance.Client, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	reply, err := a.Answer(ctx, client, Listed(models), messages, false)
	if errors.Is(err, ErrNoModel) {
		err = asking.ErrUnusable
	}
	return reply, err
}
