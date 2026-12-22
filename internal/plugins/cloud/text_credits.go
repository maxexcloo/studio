package cloud

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type creditSource struct {
	Kind      string `yaml:"kind" doc:"The provider: deepseek or refuseless." example:"deepseek"`
	URL       string `yaml:"url" doc:"Its balance endpoint." example:"https://api.deepseek.com/user/balance"`
	KeyEnv    string `yaml:"api-key-env" doc:"The environment variable holding its API key." example:"DEEPSEEK_API_KEY"`
	Dashboard string `yaml:"dashboard-url" doc:"Its usage page." example:"https://platform.deepseek.com/usage"`
}

type creditProvider struct {
	source creditSource
	client *remote.Client
}

type creditAmount struct {
	Currency  string   `json:"currency"`
	Available float64  `json:"available"`
	Granted   *float64 `json:"granted,omitempty"`
	ToppedUp  *float64 `json:"toppedUp,omitempty"`
	Balance   *float64 `json:"balance,omitempty"`
	KeyLimit  *float64 `json:"keyLimit,omitempty"`
	KeySpent  *float64 `json:"keySpent,omitempty"`
	Reserved  *float64 `json:"reserved,omitempty"`
}

type textCredit struct {
	Provider  string         `json:"provider"`
	Label     string         `json:"label"`
	Dashboard string         `json:"dashboardUrl,omitempty"`
	Amounts   []creditAmount `json:"amounts,omitempty"`
	// Used is the percent of a Grok account's weekly credits used, until ResetsAt.
	Used     *float64 `json:"used,omitempty"`
	ResetsAt string   `json:"resetsAt,omitempty"`
	Reason   string   `json:"reason,omitempty"`
}

// dashboard links an administrator to a provider's own usage page, such as the gateway's.
type dashboard struct {
	Label string `yaml:"label" json:"label" doc:"The link's name." example:"Cloud Gateway"`
	URL   string `yaml:"url" json:"url" doc:"The page." example:"https://cloud-gateway.example.org/management.html"`
}

type creditCache struct {
	dashboards []dashboard
	providers  []creditProvider
	grok       *grokUsage
	mu         sync.Mutex
	until      time.Time
	result     []textCredit
}

var creditLabels = map[string]string{"deepseek": "DeepSeek", "refuseless": "Refuseless"}

func newCreditCache(sources []creditSource, dashboards []dashboard, grok *grokUsage) (*creditCache, error) {
	c := &creditCache{dashboards: []dashboard{}, grok: grok}
	for _, d := range dashboards {
		if strings.TrimSpace(d.Label) == "" {
			return nil, fmt.Errorf("dashboards.label is required")
		}
		if _, err := remote.New(d.URL, "", time.Second); err != nil {
			return nil, fmt.Errorf("dashboards.url: %w", err)
		}
		c.dashboards = append(c.dashboards, d)
	}
	for _, src := range sources {
		if !slices.Contains([]string{"deepseek", "refuseless"}, src.Kind) {
			return nil, fmt.Errorf("text-credits kind must be deepseek or refuseless")
		}
		key, err := plugin.Env("text-credits.api-key-env", src.KeyEnv)
		if err != nil {
			return nil, err
		}
		client, err := remote.New(src.URL, key, 5*time.Second)
		if err != nil {
			return nil, fmt.Errorf("text-credits.url: %w", err)
		}
		if src.Dashboard != "" {
			if _, err := remote.New(src.Dashboard, "", time.Second); err != nil {
				return nil, fmt.Errorf("text-credits.dashboard-url: %w", err)
			}
		}
		c.providers = append(c.providers, creditProvider{src, client})
	}
	return c, nil
}

func (c *creditCache) serve(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	providers := c.read(r.Context())
	if c.grok != nil {
		providers = append(slices.Clone(providers), c.grok.read(r.Context())...)
	}
	plugin.JSON(w, 200, struct {
		Providers  []textCredit `json:"providers"`
		Dashboards []dashboard  `json:"dashboards"`
		// Held is whether Grok's weekly credits are nearly used, so cloud work runs locally.
		Held bool `json:"held"`
	}{providers, c.dashboards, c.grok.held(r.Context())})
}

func (c *creditCache) read(ctx context.Context) []textCredit {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Now().Before(c.until) {
		return c.result
	}
	result := make([]textCredit, len(c.providers))
	var requests sync.WaitGroup
	for i, p := range c.providers {
		requests.Go(func() { result[i] = p.balance(ctx) })
	}
	requests.Wait()
	if ctx.Err() == nil {
		c.result, c.until = result, time.Now().Add(time.Minute)
	}
	return result
}

func (p creditProvider) balance(ctx context.Context) textCredit {
	out := textCredit{Provider: p.source.Kind, Label: creditLabels[p.source.Kind], Dashboard: p.source.Dashboard}
	if p.source.Kind == "deepseek" {
		var reply struct {
			Available *bool `json:"is_available"`
			Balances  []struct {
				Currency string      `json:"currency"`
				Total    json.Number `json:"total_balance"`
				Granted  json.Number `json:"granted_balance"`
				ToppedUp json.Number `json:"topped_up_balance"`
			} `json:"balance_infos"`
		}
		if p.client.JSON(ctx, "GET", "", nil, &reply) == nil {
			for _, row := range reply.Balances {
				if available := parseCredit(row.Total); available != nil {
					out.Amounts = append(out.Amounts, creditAmount{Currency: row.Currency, Available: *available,
						Granted: parseCredit(row.Granted), ToppedUp: parseCredit(row.ToppedUp)})
				}
			}
			if reply.Available != nil && !*reply.Available {
				out.Reason = "The provider reports insufficient credit for API calls"
			}
		}
	} else {
		var reply struct {
			Unit      string   `json:"unit"`
			Available *float64 `json:"available"`
			Balance   *float64 `json:"balance"`
			KeyLimit  *float64 `json:"key_limit"`
			KeySpent  *float64 `json:"key_spent"`
			Reserved  *float64 `json:"reserved"`
		}
		if p.client.JSON(ctx, "GET", "", nil, &reply) == nil && reply.Unit == "usd" && reply.Available != nil {
			out.Amounts = []creditAmount{{Currency: "USD", Available: *reply.Available, Balance: reply.Balance,
				KeyLimit: reply.KeyLimit, KeySpent: reply.KeySpent, Reserved: reply.Reserved}}
		}
	}
	if len(out.Amounts) == 0 && out.Reason == "" {
		out.Reason = "Studio could not read this provider balance"
	}
	return out
}

func parseCredit(number json.Number) *float64 {
	amount, err := strconv.ParseFloat(number.String(), 64)
	if err != nil {
		return nil
	}
	return &amount
}
