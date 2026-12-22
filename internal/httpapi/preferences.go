package httpapi

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) preferences(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	if r.Method == "GET" {
		prefs, err := a.DB.Preferences(ctx, account)
		if lookup(w, err) {
			plugin.JSON(w, 200, prefs)
		}
		return
	}
	if r.Method == "DELETE" {
		prefs, err := a.DB.ResetPreferences(ctx, account)
		if lookup(w, err) {
			a.Events.Publish(account, "preferences.changed", prefs)
			plugin.JSON(w, 200, prefs)
		}
		return
	}
	var form store.Preferences
	if !plugin.Decode(w, r, &form) {
		return
	}
	prefs, err := a.DB.PatchPreferences(ctx, account, form)
	if errors.Is(err, store.ErrPreferences) {
		plugin.Problem(w, 400, err.Error())
	} else if lookup(w, err) {
		a.Events.Publish(account, "preferences.changed", prefs)
		plugin.JSON(w, 200, prefs)
	}
}

func (a API) sessions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	if r.Method == "GET" {
		list, err := a.DB.SessionDevices(ctx, account, session.Key)
		if lookup(w, err) {
			plugin.JSON(w, 200, list)
		}
		return
	}
	key := r.PathValue("id")
	hash, err := a.DB.RevokeSessionDevice(ctx, account, key)
	if lookup(w, err) {
		a.Events.Disconnect(hash)
		a.Events.Publish(account, "session.revoked", map[string]string{"id": key})
		w.WriteHeader(204)
	}
}

// signOutOthers ends every session of the account but this one, answering with what is left.
func (a API) signOutOthers(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	ended, err := a.DB.RevokeOtherSessions(ctx, account, session.Key)
	if !lookup(w, err) {
		return
	}
	for id, hash := range ended {
		a.Events.Disconnect(hash)
		a.Events.Publish(account, "session.revoked", map[string]string{"id": id})
	}
	list, err := a.DB.SessionDevices(ctx, account, session.Key)
	if lookup(w, err) {
		plugin.JSON(w, 200, list)
	}
}

// promptCount answers how many recent prompts the account keeps, pinned ones aside.
func (a API) promptCount(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, err := a.DB.PromptCount(r.Context(), session.Account.ID)
	if lookup(w, err) {
		plugin.JSON(w, 200, map[string]int{"count": n})
	}
}

func (a API) prompts(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	// Recent keeps the prompt's and the negative prompt's apart; the prompt's unless named.
	field := cmp.Or(r.URL.Query().Get("field"), "prompt")
	if field != "prompt" && field != "negative" {
		plugin.Problem(w, 400, "Choose the prompt or the negative prompt")
		return
	}
	switch r.Method {
	case "GET":
		q := r.URL.Query().Get("q")
		if len(q) > 512 {
			plugin.Problem(w, 400, "Prompt search is too long")
			return
		}
		rows, err := a.DB.Prompts(ctx, account, field, q)
		if lookup(w, err) {
			plugin.JSON(w, 200, rows)
		}
	case "POST":
		var form struct {
			Prompt string `json:"prompt"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		if prompt := strings.TrimSpace(form.Prompt); prompt == "" || len(prompt) > 16384 {
			plugin.Problem(w, 400, "Write a prompt to like")
			return
		}
		record, err := a.DB.LikePrompt(ctx, account, field, form.Prompt)
		if lookup(w, err) {
			a.Events.Publish(account, "prompt.changed", record)
			plugin.JSON(w, 200, record)
		}
	case "PATCH":
		n, ok := plugin.PathID(w, r, "id", "prompt")
		if !ok {
			return
		}
		var form struct {
			Pinned bool `json:"pinned"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		record, err := a.DB.PinPrompt(ctx, account, n, form.Pinned)
		if lookup(w, err) {
			a.Events.Publish(account, "prompt.changed", record)
			plugin.JSON(w, 200, record)
		}
	case "DELETE":
		var err error
		if r.PathValue("id") != "" {
			n, ok := plugin.PathID(w, r, "id", "prompt")
			if !ok {
				return
			}
			err = a.DB.ForgetPrompt(ctx, account, n)
		} else {
			err = a.DB.ClearPrompts(ctx, account, field)
		}
		if lookup(w, err) {
			a.Events.Publish(account, "prompt.removed", struct {
				ID string `json:"id,omitempty"`
			}{r.PathValue("id")})
			w.WriteHeader(204)
		}
	}
}

func (a API) deploymentSettings(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	// A new Studio asks for Radiance's address until the file or the app sets it.
	connect, found := false, ""
	if a.Settings != nil && !a.Settings.File.Has("radiance.url") {
		stored, err := a.DB.Settings(r.Context())
		if !lookup(w, err) {
			return
		}
		_, set := stored["radiance.url"]
		connect = !set
		if connect {
			found = a.findRadiance(r.Context())
		}
	}
	plugin.JSON(w, 200, struct {
		URL             string   `json:"publicUrl"`
		Plugins         []string `json:"plugins"`
		SingleUser      bool     `json:"singleUser"`
		ConnectRadiance bool     `json:"connectRadiance"`
		// SignIn is single-user, local or oidc.
		SignIn      string `json:"signIn"`
		Agent       bool   `json:"agent"`
		FFmpeg      bool   `json:"ffmpeg"`
		RadianceURL string `json:"radianceUrl"`
	}{
		a.PublicURL, a.pluginNames, session.Account.Local, connect, a.Auth.Mode(), a.Agent, hasFFmpeg(), found})
}

func hasFFmpeg() bool {
	_, err1 := exec.LookPath("ffmpeg")
	_, err2 := exec.LookPath("ffprobe")
	return err1 == nil && err2 == nil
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
			_, err := a.Radiance.At(url).Models(ctx)
			answers[i] = err == nil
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
