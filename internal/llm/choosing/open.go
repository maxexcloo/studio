package choosing

import (
	"context"
	"errors"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
)

// ErrNoneOpen is no chat model open on Radiance to write with.
var ErrNoneOpen = errors.New("no text model is open")

// CloudOrOpen answers messages with the model Studio's background writing uses (For), or while a cloud one is out
// with a chat model already open on Radiance, fitted to its card, of those list gives. turn runs an open model's
// writing when it has a turn. It is ErrNoneOpen without one.
func (a *Assistant) CloudOrOpen(ctx context.Context, server asking.Server, list func(context.Context) ([]radiance.Model, error),
	turn func(ctx context.Context, model string, write func(context.Context) error) error, messages []radiance.ChatMessage) (string, error) {
	usual, _ := a.For(ctx)
	reply, ok, err := a.AskCloud(asking.Fit(ctx, radiance.Model{ID: usual}), messages)
	if ok || err != nil {
		return reply, err
	}
	models, err := list(ctx)
	if err != nil {
		return "", err
	}
	model, ok := a.Local(ctx, models, "", false)
	if !ok {
		return "", ErrNoneOpen
	}
	err = turn(ctx, model, func(ctx context.Context) error {
		reply, err = a.AsPreset(ctx, model, messages, func(ctx context.Context) (string, error) {
			message, err := asking.Ask(asking.FitTo(ctx, models, model), server, model, messages, nil, nil)
			return message.Content, err
		})
		return err
	})
	return reply, err
}
