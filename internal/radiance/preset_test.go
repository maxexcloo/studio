package radiance

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func number(v float64) *float64 { return &v }

// A Radiance request carries the preset's setup, and no sampling where none is set.
func TestPresetSetsUpARadianceRequest(t *testing.T) {
	t.Parallel()
	var sent map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = map[string]any{}
		if r.Method == http.MethodPost {
			_ = json.NewDecoder(r.Body).Decode(&sent)
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			return
		}
		io.WriteString(w, `{"data":[]}`)
	}))
	t.Cleanup(upstream.Close)
	client := New(upstream.URL, "")
	messages := []ChatMessage{{Role: "system", Content: "Reply with JSON."}, {Role: "user", Content: "Write it"}}
	ask := func(p *Preset) string {
		t.Helper()
		if _, err := Ask(WithPreset(t.Context(), p), client, "writer", messages, nil, nil); err != nil {
			t.Fatal(err)
		}
		return sent["messages"].([]any)[0].(map[string]any)["content"].(string)
	}
	system := ask(&Preset{ChatPreset: settings.ChatPreset{Model: "writer", Instructions: "Be brief.", Variety: "high", Temperature: number(0), TopP: number(0.9)}})
	if sent["temperature"] != 0.0 || sent["top_p"] != 0.9 || !strings.Contains(system, "Be brief.") || !strings.Contains(system, strings.TrimSpace(Variety["high"])) || !strings.HasSuffix(system, "Reply with JSON.") {
		t.Errorf("the preset's setup should be sent: %v", sent)
	}
	for name, p := range map[string]*Preset{
		"no sampling":   {ChatPreset: settings.ChatPreset{Model: "writer"}},
		"another model": {ChatPreset: settings.ChatPreset{Model: "other", Instructions: "Be brief.", Temperature: number(1), TopP: number(1)}},
	} {
		system = ask(p)
		if _, ok := sent["temperature"]; ok || sent["top_p"] != nil || system != "Reply with JSON." {
			t.Errorf("%s: nothing should be added: %v", name, sent)
		}
	}
}

// Work with nobody here writes as the preset the setting names, and turns to its fallback, under the
// same setup, after an outage and after a refusal.
func TestUnattendedPresetFallsBack(t *testing.T) {
	t.Parallel()
	const refusal = "I'm sorry, but I can't help with that."
	preset := settings.ChatPreset{Name: "Helper", Model: "cloud/text", FallbackModel: "cloud/spare", Instructions: "Be brief.", Thinking: "high", Variety: "low", Temperature: number(0.3), TopP: number(0.8)}
	for name, c := range map[string]struct {
		reply string
		err   error
		asked string
		want  string
	}{
		"answers":  {"written", nil, "cloud/text", "written"},
		"outage":   {"", &remote.Error{Status: 503}, "cloud/text cloud/spare", "spare"},
		"refusal":  {refusal, nil, "cloud/text cloud/spare", "spare"},
		"rejected": {"", ErrRefused, "cloud/text cloud/spare", "spare"},
	} {
		var asked []string
		a := &Assistant{Model: "cloud/usual", Away: "preset:everyone:Helper", Unattended: func(context.Context) bool { return true },
			Presets: func(_ context.Context, _ accounts.Account, id string) (settings.ChatPreset, error) {
				if id != "preset:everyone:Helper" {
					return settings.ChatPreset{}, settings.ErrPreset
				}
				return preset, nil
			},
			CloudChat: func(ctx context.Context, model string, messages []ChatMessage) (string, error) {
				asked = append(asked, model)
				ctx, messages = Prepared(Fit(ctx, Model{ID: model}), model, messages)
				if !strings.Contains(messages[0].Content, "Be brief.") || !strings.Contains(messages[0].Content, strings.TrimSpace(Variety["low"])) ||
					Temperature(ctx) == nil || *Temperature(ctx) != 0.3 || TopP(ctx) == nil || *TopP(ctx) != 0.8 || ReasoningEffort(ctx) != "high" {
					t.Errorf("%s: %s was asked without the preset's setup: %q", name, model, messages[0].Content)
				}
				if model == "cloud/spare" {
					return "spare", nil
				}
				return c.reply, c.err
			}}
		reply, ok, err := a.AskCloud(WithBackground(t.Context()), []ChatMessage{{Role: "user", Content: "Write it"}})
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
	a := &Assistant{CloudChat: func(context.Context, string, []ChatMessage) (string, error) { return "", errors.New("second") }}
	for _, fallback := range []string{"", "cloud/spare"} {
		p := &Preset{ChatPreset: settings.ChatPreset{Model: "cloud/text", FallbackModel: fallback}}
		if _, err := a.Try(t.Context(), p, nil, func(context.Context) (string, error) { return "", first }); !errors.Is(err, first) {
			t.Errorf("fallback %q: %v", fallback, err)
		}
	}
}
