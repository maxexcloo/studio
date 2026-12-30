package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/recentprompts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func (a API) preferences(ctx context.Context, account accounts.Account, _ plugin.None) (settings.Preferences, error) {
	return a.DB.Settings.Preferences(ctx, account.ID)
}

type preferencesEdit struct {
	settings.Preferences
	// ChatRead is taken and dropped: pages opened before Chat kept what was read still send it.
	ChatRead json.RawMessage `json:"chatRead,omitempty"`
}

func (a API) editPreferences(ctx context.Context, account accounts.Account, in preferencesEdit) (settings.Preferences, error) {
	prefs, err := a.DB.Settings.PatchPreferences(ctx, account.ID, in.Preferences)
	if errors.Is(err, settings.ErrPreferences) || errors.Is(err, settings.ErrPresetHidden) {
		return settings.Preferences{}, plugin.ToolError{Message: err.Error()}
	}
	if err != nil {
		return settings.Preferences{}, err
	}
	if changed := prefs.Only(in.Preferences); changed != (settings.Preferences{}) {
		settings.PreferencesPatched.Publish(a.Events.Publish, account.ID, changed)
	}
	return prefs, nil
}

func (a API) resetPreferences(ctx context.Context, account accounts.Account, _ plugin.None) (settings.Preferences, error) {
	prefs, err := a.DB.Settings.ResetPreferences(ctx, account.ID)
	if err != nil {
		return settings.Preferences{}, err
	}
	settings.PreferencesChanged.Publish(a.Events.Publish, account.ID, prefs)
	return prefs, nil
}

func (a API) sessions(ctx context.Context, account accounts.Account, _ plugin.None) ([]accounts.SessionDevice, error) {
	return a.DB.Accounts.SessionDevices(ctx, account.ID, sessionOf(ctx).Key)
}

type sessionID struct {
	ID string `json:"-" path:"id"`
}

func (a API) signOutSession(ctx context.Context, account accounts.Account, in sessionID) (plugin.None, error) {
	hash, err := a.DB.Accounts.RevokeSessionDevice(ctx, account.ID, in.ID)
	if err != nil {
		return plugin.None{}, itemError(err)
	}
	a.sessionsEnded(account.ID, map[string]string{in.ID: hash})
	return plugin.None{}, nil
}

// signOutOthers ends every session of the account but this one, answering with what is left.
func (a API) signOutOthers(ctx context.Context, account accounts.Account, _ plugin.None) ([]accounts.SessionDevice, error) {
	ended, err := a.DB.Accounts.RevokeOtherSessions(ctx, account.ID, sessionOf(ctx).Key)
	if err != nil {
		return nil, err
	}
	a.sessionsEnded(account.ID, ended)
	return a.sessions(ctx, account, plugin.None{})
}

// sessionsEnded closes the streams of revoked sessions, given each one's public ID and token hash.
func (a API) sessionsEnded(account int64, ended map[string]string) {
	for id, hash := range ended {
		a.Events.Disconnect(hash)
		accounts.SessionRevoked.Publish(a.Events.Publish, account, events.Removed{ID: id})
	}
}

// recent names one of an account's lists of recent prompts.
type recent struct {
	// Field keeps the prompt's and the negative prompt's apart; the prompt's unless named.
	Field string `json:"-" query:"field"`
	// Kind is image, video or audio, which each keep their own; images' unless named.
	Kind string `json:"-" query:"kind"`
}

func (in recent) list() (field, kind string, err error) {
	field, kind = cmp.Or(in.Field, "prompt"), cmp.Or(in.Kind, "image")
	if field != "prompt" && field != "negative" {
		return "", "", plugin.ToolError{Message: "Choose the prompt or the negative prompt"}
	}
	if kind != "image" && kind != "video" && kind != "audio" {
		return "", "", plugin.ToolError{Message: "Choose images, videos or audio"}
	}
	return field, kind, nil
}

type promptSearch struct {
	recent
	Text string `json:"-" query:"q"`
}

func (a API) prompts(ctx context.Context, account accounts.Account, in promptSearch) ([]recentprompts.PromptRecord, error) {
	field, kind, err := in.list()
	if err != nil {
		return nil, err
	}
	if len(in.Text) > 512 {
		return nil, plugin.ToolError{Message: "Prompt search is too long"}
	}
	return a.DB.Prompts.Recent(ctx, account.ID, field, kind, in.Text)
}

type promptLike struct {
	recent
	Prompt string `json:"prompt"`
}

func (a API) likePrompt(ctx context.Context, account accounts.Account, in promptLike) (recentprompts.PromptRecord, error) {
	field, kind, err := in.list()
	if err != nil {
		return recentprompts.PromptRecord{}, err
	}
	if prompt := strings.TrimSpace(in.Prompt); prompt == "" || len(prompt) > 16384 {
		return recentprompts.PromptRecord{}, plugin.ToolError{Message: "Write a prompt to like"}
	}
	record, err := a.DB.Prompts.LikePrompt(ctx, account.ID, field, kind, in.Prompt)
	return a.promptSaved(account, record, err)
}

type promptID struct {
	ID int64 `json:"-" path:"id" label:"prompt"`
}

type promptPin struct {
	promptID
	Pinned bool `json:"pinned"`
}

func (a API) pinPrompt(ctx context.Context, account accounts.Account, in promptPin) (recentprompts.PromptRecord, error) {
	record, err := a.DB.Prompts.PinPrompt(ctx, account.ID, in.ID, in.Pinned)
	return a.promptSaved(account, record, err)
}

func (a API) promptSaved(account accounts.Account, record recentprompts.PromptRecord, err error) (recentprompts.PromptRecord, error) {
	if err != nil {
		return recentprompts.PromptRecord{}, itemError(err)
	}
	recentprompts.PromptChanged.Publish(a.Events.Publish, account.ID, record)
	return record, nil
}

func (a API) forgetPrompt(ctx context.Context, account accounts.Account, in promptID) (plugin.None, error) {
	if err := a.DB.Prompts.ForgetPrompt(ctx, account.ID, in.ID); err != nil {
		return plugin.None{}, itemError(err)
	}
	recentprompts.PromptsRemoved.Publish(a.Events.Publish, account.ID, recentprompts.PromptRemoved{ID: strconv.FormatInt(in.ID, 10)})
	return plugin.None{}, nil
}

func (a API) clearPrompts(ctx context.Context, account accounts.Account, in recent) (plugin.None, error) {
	field, kind, err := in.list()
	if err != nil {
		return plugin.None{}, err
	}
	if err := a.DB.Prompts.ClearPrompts(ctx, account.ID, field, kind); err != nil {
		return plugin.None{}, err
	}
	recentprompts.PromptsRemoved.Publish(a.Events.Publish, account.ID, recentprompts.PromptRemoved{})
	return plugin.None{}, nil
}

type deployment struct {
	URL        string   `json:"publicUrl"`
	Plugins    []string `json:"plugins"`
	SingleUser bool     `json:"singleUser"`
	// SignIn is single-user, local or oidc.
	SignIn  string `json:"signIn"`
	Agent   bool   `json:"agent"`
	Updates bool   `json:"updates"`
	// RadianceURL is the address Radiance answers at, which the setup steps start from until the
	// file or the app sets it.
	RadianceURL string `json:"radianceUrl"`
}

func (a API) deploymentSettings(ctx context.Context, account accounts.Account, _ plugin.None) (deployment, error) {
	admin := account.Role == accounts.Administrator
	out := deployment{URL: a.PublicURL, Plugins: a.pluginNames, SingleUser: account.Local, SignIn: a.Auth.Mode(),
		Agent: admin && a.Agent != nil, Updates: admin && a.Updater != nil}
	setup, err := a.needsSetup(ctx, account)
	if err != nil {
		return deployment{}, err
	}
	if setup && !a.Settings.File.Has("radiance.url") && !config.HasEnv("radiance.url") {
		stored, err := a.DB.Settings.All(ctx)
		if err != nil {
			return deployment{}, err
		}
		if _, set := stored["radiance.url"]; !set {
			out.RadianceURL = a.findRadiance(ctx)
		}
	}
	return out, nil
}

type radianceProbe struct {
	mu     sync.Mutex
	found  string
	at     time.Time
	active chan struct{}
}

// findRadiance returns the first of the default address and compose's that answers, or "",
// caching the result briefly and coalescing concurrent probes so settings requests do not block
// for two seconds each.
func (a API) findRadiance(ctx context.Context) string {
	p := &a.Settings.probe
	for {
		p.mu.Lock()
		if !p.at.IsZero() && time.Since(p.at) < 30*time.Second {
			found := p.found
			p.mu.Unlock()
			return found
		}
		if p.active != nil {
			wait := p.active
			p.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return ""
			}
		}
		done := make(chan struct{})
		p.active = done
		p.mu.Unlock()

		found := a.probeRadiance(ctx)
		p.mu.Lock()
		if ctx.Err() == nil {
			p.found, p.at = found, time.Now()
		}
		p.active = nil
		close(done)
		p.mu.Unlock()
		return found
	}
}

func (a API) probeRadiance(ctx context.Context) string {
	candidates := []string{"http://radiance:8000"}
	for _, s := range a.Settings.List {
		if s.Key == "radiance.url" {
			candidates = append([]string{fmt.Sprint(s.Default)}, candidates...)
		}
	}
	answers := make([]bool, len(candidates))
	var wg sync.WaitGroup
	for i, url := range candidates {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			answers[i] = a.Radiance.At(url).Reach(ctx) == nil
		})
	}
	wg.Wait()
	for i, ok := range answers {
		if ok {
			return candidates[i]
		}
	}
	return ""
}
