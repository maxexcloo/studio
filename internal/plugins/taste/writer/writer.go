// Package writer is all that Taste's text models are told and asked, and how their replies are read: names for
// themes, one wider phrase for several, prompt ideas' goal and the sentence that says what was learnt. It picks
// the model and calls it. It knows nothing of storage, routes or jobs: it is handed what it needs of them.
package writer

import (
	"context"
	"errors"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Service asks Studio's text models.
type Service struct {
	Assistant *choosing.Assistant
	Radiance  *radiance.Client
	// Catalogue lists the models an account may use, WriteFor readies a context to write for it, and
	// OwnWriterOut reports whether an error is an outage of the account's own writer.
	Catalogue    func(context.Context, accounts.Account) ([]radiance.Model, error)
	WriteFor     func(context.Context, accounts.Account) context.Context
	OwnWriterOut func(ctx context.Context, a accounts.Account, model string, err error) bool
	// Write answers a text model's messages; nil uses the assistant model.
	Write func(context.Context, []radiance.ChatMessage) (string, error)
}

// Ready reports whether there is a text model to ask.
func (s *Service) Ready() bool {
	return s.Write != nil || s.Assistant != nil && s.Radiance != nil
}

// ask has the assistant model answer an instruction in a JSON object, read into T and
// checked by check (asking.Write).
func ask[T any](ctx context.Context, s *Service, a accounts.Account, job, instruction string, check func(*T) string) (T, error) {
	ctx = asking.WithJob(radiance.WithBackground(ctx), job)
	ask := s.Write
	if ask == nil {
		models, err := s.Catalogue(ctx, a)
		if err != nil {
			return *new(T), err
		}
		ctx = s.WriteFor(ctx, a)
		ask = func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return s.assistantReply(ctx, models, messages)
		}
	}
	return asking.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, check)
}

// assistantReply answers with the cloud assistant model, else a chat model open on Radiance.
func (s *Service) assistantReply(ctx context.Context, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	reply, err := s.Assistant.Answer(ctx, s.Radiance, choosing.Listed(models), messages, false)
	if errors.Is(err, choosing.ErrNoModel) {
		err = asking.ErrUnusable
	}
	return reply, err
}
