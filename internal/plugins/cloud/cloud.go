package cloud

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var migration embed.FS

type Plugin struct{}
type cloud struct {
	Publish  func(int64, string, any) error
	db       *store.Store
	client   *remote.Client
	limit    int
	hosts    []string
	fallback map[string]string
	grok     *grokUsage
	listed   *gatewayModels
}
type provider struct {
	*cloud
	kind string
}

type settings struct {
	URL        string           `yaml:"url" doc:"The cloud gateway that makes cloud images and videos." example:"https://cloud-gateway.example.org" app:"true"`
	Key        string           `yaml:"api-key-env" doc:"The environment variable holding the gateway's API key." example:"STUDIO_CLOUD_API_KEY"`
	Limit      int              `yaml:"daily-limit" min:"1" max:"10000" doc:"Cloud jobs each account may run a day." example:"10" app:"true"`
	Hosts      []string         `yaml:"media-hosts" doc:"Hosts Studio may download cloud results from." example:"[imagine-public.x.ai]" app:"true"`
	Credits    []creditSource   `yaml:"text-credits" doc:"Text providers whose balances administrators can read on demand; optional."`
	Dashboards []dashboard      `yaml:"dashboards" doc:"Links administrators to providers' own usage pages; optional."`
	GrokUsage  *grokUsageSource `yaml:"grok-usage" doc:"Reads each Grok account's weekly credits through CLIProxyAPI's management API; once every account has used 80%, cloud work Studio starts for an account runs on its fallback model until the week resets. Optional."`
	Fallback   struct {
		Image string `yaml:"image" options:"models:image" doc:"The local image model that takes cloud image work Grok refuses, the daily limit leaves no room for or Grok's weekly credits hold back." example:"image-model" app:"true"`
		Video string `yaml:"video" options:"models:video" doc:"The local video model that takes cloud video work Grok refuses, the daily limit leaves no room for or Grok's weekly credits hold back." example:"video-model" app:"true"`
	} `yaml:"fallback" doc:"Local models that run cloud work Grok can't; optional."`
	Chat *chatGateway `yaml:"chat" doc:"An OpenAI-compatible gateway serving cloud/ chat models, which Chat lists and the assistant may name; Studio sends their IDs as written. Optional."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if cfg.Limit <= 0 {
		return plugin.Contribution{}, errors.New("daily-limit must be positive")
	}
	key, err := plugin.Env("api-key-env", cfg.Key)
	if err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.URL, key, 90*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	grok, err := newGrokUsage(cfg.GrokUsage)
	if err != nil {
		return plugin.Contribution{}, err
	}
	credits, err := newCreditCache(cfg.Credits, cfg.Dashboards, grok)
	if err != nil {
		return plugin.Contribution{}, err
	}
	fallback := map[string]string{}
	for kind, model := range map[string]string{"image": cfg.Fallback.Image, "video": cfg.Fallback.Video} {
		if model == "" {
			continue
		}
		if strings.TrimSpace(model) != model || matches(kind, model) {
			return plugin.Contribution{}, errors.New("fallback names a local image or video model per kind")
		}
		fallback[kind] = model
	}
	var shared *plugin.Cloud
	if cfg.Chat != nil {
		if shared, err = cfg.Chat.cloud(); err != nil {
			return plugin.Contribution{}, err
		}
	}
	c := &cloud{deps.Publish, deps.Store, client, cfg.Limit, cfg.Hosts, fallback, grok, &gatewayModels{client: client}}
	migrations, _ := fs.Sub(migration, "migrations")
	return plugin.Contribution{Migrations: migrations, Events: []string{"quota"}, Cloud: shared,
		Jobs: map[string]queue.Provider{"image": provider{c, "image"}, "video": provider{c, "video"}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/fallbacks", Handler: c.fallbacks},
			{Method: "GET", Path: "/models", Handler: c.models},
			{Method: "GET", Path: "/usage", Handler: c.usage},
			{Method: "GET", Path: "/text-credits", Handler: credits.serve},
			{Method: "POST", Path: "/quota", Handler: c.raise},
		},
	}, nil
}

func matches(kind, model string) bool {
	prefix := "grok-imagine-" + kind
	return model == prefix || strings.HasPrefix(model, prefix+"-")
}
func (p provider) Authorize(_ context.Context, a store.Account, model string) error {
	if !a.Access.Features["cloudModels"] {
		return store.FeatureError("cloudModels")
	}
	if !matches(p.kind, model) {
		return store.ErrModelAccess
	}
	return nil
}
func (p provider) Admit(ctx context.Context, tx *sql.Tx, j store.Job) error {
	var request struct {
		Prompt string
		N      *int
	}
	if json.Unmarshal(j.Request, &request) != nil || strings.TrimSpace(request.Prompt) == "" || (request.N != nil && *request.N != 1) {
		return fmt.Errorf("%w: cloud jobs require a prompt and make one result", queue.ErrInvalidJob)
	}
	day := time.UnixMilli(j.CreatedAt).UTC().Format(time.DateOnly)
	var n int
	err := tx.QueryRowContext(ctx, `INSERT INTO cloud_usage VALUES(?1,?2,?4)
		ON CONFLICT(account_id,day) DO UPDATE SET count=count+?4 WHERE count+?4 <= ?3+
		coalesce((SELECT extra FROM cloud_quota WHERE account_id=?1 AND day=?2),0)
		RETURNING count`, j.AccountID, day, p.limit, p.Credits(j)).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return queue.ErrDailyLimit
	}
	return err
}
func (provider) Credits(store.Job) int { return 1 }
func (c *cloud) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["cloudModels"] {
		plugin.Problem(w, 403, "Your group does not grant cloud model access")
		return
	}
	ids, err := c.listed.list(r.Context())
	if err != nil {
		plugin.Problem(w, 502, "Could not load cloud models")
		return
	}
	items := []generationModel{}
	for _, id := range ids {
		for _, kind := range []string{"image", "video"} {
			if matches(kind, id) {
				items = append(items, generationModel{ID: id, Name: radiance.CloudModelName(id), Kind: "cloud." + kind, Qualities: qualities[id]})
			}
		}
	}
	plugin.JSON(w, 200, map[string]any{"data": items})
}

// generationModel is a cloud generation model and the qualities it offers beyond its default.
type generationModel struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Qualities []string `json:"qualities,omitempty"`
}

// qualities are the quality choices a Grok model takes; it picks one itself when given none.
var qualities = map[string][]string{"grok-imagine-image-2.0": {"low", "medium"}}

// fallbackModel is the local model that takes a cloud kind's work (cloud.image or cloud.video).
type fallbackModel struct {
	Kind  string `json:"kind"`
	Model string `json:"model"`
}

// fallbacks lists the local model each cloud kind falls back to, among those the account may use.
func (c *cloud) fallbacks(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["cloudModels"] {
		plugin.Problem(w, 403, "Your group does not grant cloud model access")
		return
	}
	items := []fallbackModel{}
	for _, kind := range []string{"image", "video"} {
		model := c.fallback[kind]
		if model != "" && c.db.CheckModel(r.Context(), a, model) == nil {
			items = append(items, fallbackModel{"cloud." + kind, model})
		}
	}
	plugin.JSON(w, 200, map[string]any{"data": items})
}
func (c *cloud) usage(w http.ResponseWriter, r *http.Request, a store.Account) {
	now := time.Now().UTC()

	q, err := c.quota(r.Context(), a.ID, now)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, q)
}

type quotaStatus struct {
	Used     int       `json:"used"`
	Limit    int       `json:"limit"`
	ResetsAt time.Time `json:"resetsAt"`
}

func (c *cloud) quota(ctx context.Context, id int64, now time.Time) (quotaStatus, error) {
	q := quotaStatus{ResetsAt: now.Truncate(24 * time.Hour).Add(24 * time.Hour)}
	err := c.db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT coalesce((SELECT count FROM cloud_usage WHERE account_id=?1 AND day=?2),0),
			?3+coalesce((SELECT extra FROM cloud_quota WHERE account_id=?1 AND day=?2),0)`, id, now.Format(time.DateOnly), c.limit).
			Scan(&q.Used, &q.Limit)
	})
	return q, err
}

func (c *cloud) raise(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	var form struct {
		AccountID  int64 `json:"accountId"`
		Additional int   `json:"additional"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.AccountID <= 0 || form.Additional <= 0 || form.Additional > 1000 {
		plugin.Problem(w, 400, "Choose an account and an increase from 1 to 1000")
		return
	}
	ctx := r.Context()
	if _, err := c.db.EnabledAccount(ctx, form.AccountID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			plugin.Problem(w, 404, "Account not found")
		} else {
			plugin.Internal(w, err)
		}
		return
	}
	now := time.Now().UTC()
	err := c.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO cloud_quota VALUES (?,?,?)
			ON CONFLICT(account_id,day) DO UPDATE SET extra=extra+excluded.extra`, form.AccountID, now.Format(time.DateOnly), form.Additional)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	q, err := c.quota(ctx, form.AccountID, now)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	c.Publish(form.AccountID, "quota", q)
	plugin.JSON(w, 200, q)
}
