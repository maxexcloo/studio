package cloud

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

type grokUsageSource struct {
	URL    string `yaml:"url" doc:"CLIProxyAPI address for Grok weekly quota checks." example:"https://cloud-gateway.example.org"`
	KeyEnv string `yaml:"management-key-env" doc:"Environment variable holding the CLIProxyAPI management key." example:"STUDIO_CLOUD_GROK_USAGE_MANAGEMENT_KEY"`
}

// holdPercent is the weekly credit use past which, on every Grok account, cloud work runs locally.
const holdPercent = 80

const grokDashboard = "https://grok.com/dashboard"

// grokBilling is the Grok CLI's billing call, as CLIProxyAPI's management panel makes it with the
// account's token.
var grokBilling = map[string]string{
	"Authorization":         "Bearer $TOKEN$",
	"x-xai-token-auth":      "xai-grok-cli",
	"x-grok-client-version": "1.0.70",
	"user-agent":            "grok-pager/1.0.70 grok-shell/1.0.70 (macos; aarch64)",
}

// grokUsage reads each Grok account's share of its weekly credits through CLIProxyAPI's
// management API at most once a minute. The last reading answers while the next loads, and a
// failed read keeps an account's last usage until its week resets.
type grokUsage struct {
	client  *remote.Client
	mu      sync.Mutex
	current []textCredit
	until   time.Time
	loading bool
	loaded  chan struct{}
	once    sync.Once
}

func newGrokUsage(src *grokUsageSource) (*grokUsage, error) {
	if src == nil {
		return nil, nil
	}
	endpoint := strings.TrimRight(src.URL, "/") + "/v8/management"
	if _, err := remote.New(endpoint, "", 15*time.Second); err != nil {
		return nil, fmt.Errorf("grok-usage.url: %w", err)
	}
	key, err := plugin.Env("grok-usage.management-key-env", src.KeyEnv)
	if err != nil {
		return nil, err
	}
	// Grok's billing sometimes takes over five seconds to answer.
	client, err := remote.New(endpoint, key, 15*time.Second)
	if err != nil {
		return nil, fmt.Errorf("grok-usage.url: %w", err)
	}
	return &grokUsage{client: client, loaded: make(chan struct{})}, nil
}

func (g *grokUsage) read(ctx context.Context) []textCredit {
	g.mu.Lock()
	if !g.loading && time.Now().After(g.until) {
		g.loading = true
		go g.refresh()
	}
	g.mu.Unlock()
	select {
	case <-g.loaded:
	case <-ctx.Done():
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.current
}

// held reports whether every Grok account has used holdPercent of its week; unknown usage never holds.
func (g *grokUsage) held(ctx context.Context) bool {
	if g == nil {
		return false
	}
	accounts := g.read(ctx)
	for _, a := range accounts {
		if a.Used == nil || *a.Used < holdPercent {
			return false
		}
	}
	return len(accounts) > 0
}

// quota is the least-used Grok account's share of its week, from 0 to 100, and when that week
// resets; ok is false while no account's usage is known.
func (g *grokUsage) quota(ctx context.Context) (used float64, resets time.Time, ok bool) {
	if g == nil {
		return 0, time.Time{}, false
	}
	for _, a := range g.read(ctx) {
		if a.Used != nil && (!ok || *a.Used < used) {
			used, ok = *a.Used, true
			resets, _ = time.Parse(time.RFC3339, a.ResetsAt)
		}
	}
	return used, resets, ok
}

func (g *grokUsage) refresh() {
	readings, ok := g.fetch(context.Background())
	now := time.Now()
	g.mu.Lock()
	defer g.mu.Unlock()
	if !ok {
		kept := make([]textCredit, 0, len(g.current))
		for _, last := range g.current {
			if last.Used != nil && !resetBy(last.ResetsAt, now) {
				kept = append(kept, last)
			}
		}
		if len(kept) > 0 {
			readings = kept
		}
	} else {
		for i, reading := range readings {
			for _, last := range g.current {
				if reading.Used == nil && last.Label == reading.Label && last.Used != nil && !resetBy(last.ResetsAt, now) {
					readings[i] = last
				}
			}
		}
	}
	g.current, g.until, g.loading = readings, time.Now().Add(time.Minute), false
	g.once.Do(func() { close(g.loaded) })
}

func resetBy(resetsAt string, now time.Time) bool {
	at, err := time.Parse(time.RFC3339, resetsAt)
	return err == nil && !at.After(now)
}

func (g *grokUsage) fetch(ctx context.Context) ([]textCredit, bool) {
	var credentials struct {
		Files []struct {
			AuthIndex string `json:"auth_index"`
			Disabled  bool   `json:"disabled"`
			Provider  string `json:"provider"`
		} `json:"files"`
	}
	if g.client.JSON(ctx, "GET", "/credentials", nil, &credentials) != nil {
		return []textCredit{grokUnknown("Grok", "CLIProxyAPI's credentials could not be read")}, false
	}
	var accounts []string
	for _, f := range credentials.Files {
		if f.Provider == "xai" && !f.Disabled && f.AuthIndex != "" {
			accounts = append(accounts, f.AuthIndex)
		}
	}
	out := make([]textCredit, len(accounts))
	var requests sync.WaitGroup
	for i, index := range accounts {
		label := "Grok"
		if len(accounts) > 1 {
			label = "Grok " + strconv.Itoa(i+1)
		}
		requests.Go(func() { out[i] = g.account(ctx, index, label) })
	}
	requests.Wait()
	return out, true
}

func (g *grokUsage) account(ctx context.Context, index, label string) textCredit {
	body, _ := json.Marshal(map[string]any{"auth_index": index, "method": "GET", "header": grokBilling,
		"url": "https://cli-chat-proxy.grok.com/v1/billing?format=credits"})
	var reply struct {
		StatusCode int    `json:"status_code"`
		Body       string `json:"body"`
	}
	if g.client.JSON(ctx, "POST", "/requests/api-call", body, &reply) != nil {
		return grokUnknown(label, "Grok's usage could not be read")
	}
	if reply.StatusCode != 200 {
		return grokUnknown(label, fmt.Sprintf("Grok's billing returned HTTP %d", reply.StatusCode))
	}
	var billing struct {
		Config struct {
			Percent       json.Number `json:"creditUsagePercent"`
			CurrentPeriod struct {
				End string `json:"end"`
			} `json:"currentPeriod"`
		} `json:"config"`
	}
	var used *float64
	if json.Unmarshal([]byte(reply.Body), &billing) == nil {
		used = parseCredit(billing.Config.Percent)
	}
	if used == nil || *used < 0 {
		return grokUnknown(label, "Grok's billing reported no weekly usage")
	}
	return textCredit{Provider: "grok", Label: label, Dashboard: grokDashboard, Used: used, ResetsAt: billing.Config.CurrentPeriod.End}
}

func grokUnknown(label, reason string) textCredit {
	return textCredit{Provider: "grok", Label: label, Dashboard: grokDashboard, Reason: reason}
}
