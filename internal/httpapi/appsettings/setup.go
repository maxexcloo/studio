package appsettings

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// setupKey is the runtime setting that says an administrator has been through the setup steps, or
// that Studio was in use before it had them.
const setupKey = "setup"

// NeedsSetup reports whether the web app should open the setup steps for this account.
func (a API) NeedsSetup(ctx context.Context, account accounts.Account) (bool, error) {
	if a.Settings == nil || account.Role != accounts.Administrator {
		return false, nil
	}
	done := false
	_, err := a.DB.Settings.Setting(ctx, setupKey, &done)
	return !done, err
}

// finishSetup keeps the setup steps from opening by themselves again.
func (a API) finishSetup(ctx context.Context, account accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, core.AdminError(a.DB.Settings.SaveSetting(ctx, account.ID, setupKey, true, nil))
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
	out := deployment{URL: a.PublicURL, Plugins: a.PluginNames, SingleUser: account.Local, SignIn: a.Auth.Mode(),
		Agent: admin && a.Agent != nil, Updates: admin && a.Updater != nil}
	setup, err := a.NeedsSetup(ctx, account)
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

type radianceTestRequest struct {
	URL       string `json:"url"`
	APIKeyEnv string `json:"apiKeyEnv,omitempty"`
}

type radianceTestResult struct {
	OK         bool   `json:"ok"`
	Models     int    `json:"models,omitempty"`
	LatencyMs  int64  `json:"latencyMs,omitempty"`
	Error      string `json:"error,omitempty"`
	MissingEnv string `json:"missingEnv,omitempty"`
}

// testRadiance checks whether a candidate Radiance URL (and optional API key environment variable)
// answers before saving it, returning live model count and latency or a plain-English error.
func (a API) testRadiance(ctx context.Context, account accounts.Account, in radianceTestRequest) (radianceTestResult, error) {
	if err := core.Administrators(account); err != nil {
		return radianceTestResult{}, err
	}
	target := strings.TrimSpace(in.URL)
	if target == "" {
		return radianceTestResult{}, plugin.ToolError{Message: "Provide a Radiance address to test"}
	}
	var client *radiance.Client
	envName := strings.TrimSpace(in.APIKeyEnv)
	if envName != "" {
		if !config.ValidEnvName(envName) {
			return radianceTestResult{}, plugin.ToolError{Message: "Provide an environment variable name such as " + config.Variable("radiance.api-key-env")}
		}
		key := os.Getenv(envName)
		if key == "" {
			return radianceTestResult{
				Error:      "The environment variable " + envName + " is not set.",
				MissingEnv: envName,
			}, nil
		}
		client = radiance.New(target, key)
	} else if a.Radiance != nil {
		client = a.Radiance.At(target)
	} else {
		client = radiance.New(target, "")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	start := time.Now()
	models, err := client.Probe(ctx)
	latency := time.Since(start).Milliseconds()
	if err != nil {
		return radianceTestResult{Error: err.Error(), LatencyMs: latency}, nil
	}
	return radianceTestResult{OK: true, Models: models, LatencyMs: latency}, nil
}
