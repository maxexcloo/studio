package choosing

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Work with nobody here writes as the preset the setting names, and turns to its fallback, under the
// same setup, after an outage and after a refusal.
func TestUnattendedPresetFallsBack(t *testing.T) {
	t.Parallel()
	const refusal = "I'm sorry, but I can't help with that."
	preset := settings.ChatPreset{Name: "Helper", Model: "cloud/text", FallbackModel: "cloud/spare", Instructions: "Be brief.", Thinking: "high", Variety: "low", Temperature: new(0.3), TopP: new(0.8)}
	for name, c := range map[string]struct {
		reply string
		err   error
		asked string
		want  string
	}{
		"answers":  {"written", nil, "cloud/text", "written"},
		"outage":   {"", &remote.Error{Status: 503}, "cloud/text cloud/spare", "spare"},
		"refusal":  {refusal, nil, "cloud/text cloud/spare", "spare"},
		"rejected": {"", radiance.ErrRefused, "cloud/text cloud/spare", "spare"},
	} {
		var asked []string
		a := &Assistant{Model: "cloud/usual", Away: "preset:everyone:Helper", Unattended: func(context.Context) bool { return true },
			Presets: func(_ context.Context, _ accounts.Account, id string) (settings.ChatPreset, error) {
				if id != "preset:everyone:Helper" {
					return settings.ChatPreset{}, settings.ErrPreset
				}
				return preset, nil
			},
			CloudChat: func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
				asked = append(asked, model)
				ctx, messages = asking.Prepared(asking.Fit(ctx, radiance.Model{ID: model}), model, messages)
				if !strings.Contains(messages[0].Content, "Be brief.") || !strings.Contains(messages[0].Content, strings.TrimSpace(asking.Variety["low"])) ||
					asking.Temperature(ctx) == nil || *asking.Temperature(ctx) != 0.3 || asking.TopP(ctx) == nil || *asking.TopP(ctx) != 0.8 || asking.ReasoningEffort(ctx) != "high" {
					t.Errorf("%s: %s was asked without the preset's setup: %q", name, model, messages[0].Content)
				}
				if model == "cloud/spare" {
					return "spare", nil
				}
				return c.reply, c.err
			}}
		reply, ok, err := a.AskCloud(radiance.WithBackground(t.Context()), []radiance.ChatMessage{{Role: "user", Content: "Write it"}})
		if !ok || err != nil || reply != c.want || strings.Join(asked, " ") != c.asked {
			t.Errorf("%s: %q %v %v, asked %v", name, reply, ok, err, asked)
		}
	}
}

// A preset the account may not use, or that is gone, leaves the setting unset.
func TestPresetOutOfReachIsUnset(t *testing.T) {
	t.Parallel()
	a := &Assistant{Model: "preset:everyone:Open", Presets: func(_ context.Context, account accounts.Account, _ string) (settings.ChatPreset, error) {
		if !account.Access.Features["uncensoredModels"] {
			return settings.ChatPreset{}, settings.ErrPreset
		}
		return settings.ChatPreset{Name: "Open", Model: "cloud/text-uncensored"}, nil
	}}
	if id, model := a.Default(t.Context()); id != "" || model != "" {
		t.Errorf("a call for nobody came to %q %q", id, model)
	}
	allowed := WithAccount(t.Context(), accounts.Account{Access: accounts.Access{Features: map[string]bool{"uncensoredModels": true}}})
	if id, model := a.Default(allowed); id != "preset:everyone:Open" || model != "cloud/text-uncensored" {
		t.Errorf("an allowed call came to %q %q", id, model)
	}
}

// The first failure stands where the fallback fails too, and a preset without one only asks.
func TestTryKeepsTheFirstFailure(t *testing.T) {
	t.Parallel()
	first := errors.New("first")
	a := &Assistant{CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) { return "", errors.New("second") }}
	for _, fallback := range []string{"", "cloud/spare"} {
		p := &asking.Preset{ChatPreset: settings.ChatPreset{Model: "cloud/text", FallbackModel: fallback}}
		if _, err := a.Try(t.Context(), p, nil, func(context.Context) (string, error) { return "", first }); !errors.Is(err, first) {
			t.Errorf("fallback %q: %v", fallback, err)
		}
	}
}

// A refusal inside the JSON a writer asked for goes to the preset's fallback, and without one is a refusal, never
// a prompt.
func TestARefusalInJSONFallsBack(t *testing.T) {
	t.Parallel()
	const refusal = `{"title":"A Study","prompt":"I'm sorry, but I can't help with that."}`
	type written struct{ Title, Prompt string }
	for _, fallback := range []string{"cloud/spare", ""} {
		var asked []string
		a := &Assistant{CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
			asked = append(asked, model)
			return `{"title":"A Study","prompt":"A lighthouse at dusk."}`, nil
		}}
		p := &asking.Preset{ChatPreset: settings.ChatPreset{Model: "cloud/text", FallbackModel: fallback}}
		got, _, err := asking.Write(t.Context(), []radiance.ChatMessage{{Role: "user", Content: "Write it"}}, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return a.Try(ctx, p, messages, func(context.Context) (string, error) {
				asked = append(asked, p.Model)
				return refusal, nil
			})
		}, func(*written) string { return "" })
		if fallback != "" && (err != nil || got.Prompt != "A lighthouse at dusk." || len(asked) != 2) {
			t.Errorf("the fallback should write: %+v %v, asked %v", got, err, asked)
		}
		if fallback == "" && (!errors.Is(err, radiance.ErrRefused) || len(asked) != 1) {
			t.Errorf("a refusal was taken for a prompt: %+v %v, asked %v", got, err, asked)
		}
	}
}
