// Package naming puts short names and words to what there is: a chat's title, a run's name and notes, what a group
// of pictures or several of a person's entries share, a LoRA's details, and what a picture shows by its prompt.
//
// Callers hand over what is to be named as plain values, and keep what comes back.
package naming

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Namer names what an account's chats hold.
type Namer struct {
	Texts   choosing.Writers
	Account accounts.Account
}

// Grouper names what several things share, with Studio's text models in the background.
type Grouper struct {
	Assistant *choosing.Assistant
	Radiance  *radiance.Client
	// Catalogue lists the models an account may use, and WriteFor readies a context to write for it.
	Catalogue func(context.Context, accounts.Account) ([]radiance.Model, error)
	WriteFor  func(context.Context, accounts.Account) context.Context
	// Write answers a text model's messages; nil uses the assistant model.
	Write func(context.Context, []radiance.ChatMessage) (string, error)
}

// Ready reports whether there is a text model to ask.
func (s *Grouper) Ready() bool {
	return s.Write != nil || s.Assistant != nil && s.Radiance != nil
}

// ask has the assistant model answer an instruction in a JSON object, read into T and
// checked by check (asking.Write).
func ask[T any](ctx context.Context, s *Grouper, a accounts.Account, job, instruction string, check func(*T) string) (T, error) {
	ctx = asking.WithJob(radiance.WithBackground(ctx), job)
	ask := s.Write
	if ask == nil {
		models, err := s.Catalogue(ctx, a)
		if err != nil {
			return *new(T), err
		}
		ctx = s.WriteFor(ctx, a)
		ask = func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return s.Assistant.AnswerFrom(ctx, s.Radiance, models, messages)
		}
	}
	named, _, err := asking.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, check)
	return named, err
}
