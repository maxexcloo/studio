package worker

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A refusal that reaches Dream is final, its uncensored version already tried, and Dream says so.
func TestRefusedIdeaIsFinal(t *testing.T) {
	t.Parallel()
	services, a, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A glassblower shapes a vase at a furnace."}`)
	s := New(&core.Service{Services: services})
	asked := 0
	s.Assistant = &radiance.Assistant{Away: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
		asked++
		return "I'm sorry, but I can't help with that.", nil
	}}
	c := wire.Card{Prompt: "A new idea.", Inputs: json.RawMessage(`{}`)}
	err := s.writer.WriteIdea(t.Context(), a, &c, writer.Writing{Template: c.Prompt, Kind: "image", Model: "m"})
	if !errors.Is(err, radiance.ErrRefused) || asked != 1 || len(*sent) != 0 {
		t.Fatalf("a refusal asked %d times and %d local: %v", asked, len(*sent), err)
	}
	if got := unwrittenStatus(generate.Unwritten(err)); !strings.Contains(got, "Refused") {
		t.Errorf("Dream says %q", got)
	}
}

// Every prompt Dream has written follows the content access of the account it is for.
func TestEveryDreamPromptFollowsItsAccountsAccess(t *testing.T) {
	t.Parallel()
	change := writer.Writing{Kind: "image", Model: "m", Mode: "edit", Change: "Make it night.", Source: "A pier."}
	for name, write := range map[string]func(*Service, accounts.Account){
		"idea": func(s *Service, a accounts.Account) {
			s.writer.WriteIdea(t.Context(), a, &wire.Card{}, writer.Writing{Template: "A new idea.", Kind: "image", Model: "m"})
		},
		"change": func(s *Service, a accounts.Account) { s.writer.WriteChange(t.Context(), a, &wire.Card{}, change) },
		"wording": func(s *Service, a accounts.Account) {
			c := wire.WithInputs(wire.Card{}, wire.Inputs{Sides: []wire.Side{{Label: learn.NewWording}}})
			s.writer.WriteWording(t.Context(), a, &c, change)
		},
		"series": func(s *Service, a accounts.Account) {
			c := wire.WithInputs(wire.Card{}, wire.Inputs{Prompts: []string{"A pier."}})
			s.writer.WriteSeries(t.Context(), a, &c, writer.Writing{Kind: "image", Model: "m", Source: "A pier."})
		},
		"clip": func(s *Service, a accounts.Account) {
			c := wire.Card{Kind: "video", Source: "explore", Prompt: "Waves at a pier.", Inputs: json.RawMessage(`{"model":"h3"}`)}
			s.writer.WriteClip(t.Context(), a, &c, map[string]capability.Set{}, 5, "off")
		},
		"character": func(s *Service, a accounts.Account) {
			listed, _ := s.Radiance.Catalogue(t.Context(), s.Store.Models, a)
			s.writeCharacter(t.Context(), a, "A tall sailor", pictureMaker{RadianceModels: &core.RadianceModels{Listed: listed}})
		},
	} {
		for _, allowed := range []bool{false, true} {
			services, a, sent := dreamtest.FakeChat(t, "resident", "no")
			s := New(&core.Service{Services: services})
			if err := library.Migrate(t.Context(), s.Store); err != nil {
				t.Fatal(err)
			}
			a.Access.Features["uncensoredModels"] = allowed
			write(s, a)
			if len(*sent) == 0 || !strings.Contains((*sent)[0], prompts.Content(allowed)) || strings.Contains((*sent)[0], prompts.Content(!allowed)) {
				t.Errorf("%s with uncensored models %t doesn't follow its account: %v", name, allowed, *sent)
			}
		}
	}
}
