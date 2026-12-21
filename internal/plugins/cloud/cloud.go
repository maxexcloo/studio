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
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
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
	// studio ends as Studio stops.
	studio   context.Context
	db       *store.Store
	client   *remote.Client
	download *remote.Client
	limit    int
	hosts    []string
	fallback map[string]string
	grok     *grokUsage
	listed   *gatewayModels

	terminatedMu sync.Mutex
	terminated   map[string]time.Time
}

func (c *cloud) downloadClient() *remote.Client {
	if c.download != nil {
		return c.download
	}
	return c.client
}

// markTerminated records a remote video ID whose upstream job already ended (e.g. after a 400
// rejection or failed status), so a follow-up Cancel skips a noisy 404 DELETE.
func (c *cloud) markTerminated(id string) {
	if id == "" {
		return
	}
	now := time.Now()
	c.terminatedMu.Lock()
	defer c.terminatedMu.Unlock()
	if c.terminated == nil {
		c.terminated = map[string]time.Time{}
	}
	if len(c.terminated) >= 256 {
		for k, at := range c.terminated {
			if now.Sub(at) > 10*time.Minute {
				delete(c.terminated, k)
			}
		}
		if len(c.terminated) >= 256 {
			clear(c.terminated)
		}
	}
	c.terminated[id] = now
}

func (c *cloud) consumeTerminated(id string) bool {
	if id == "" {
		return false
	}
	c.terminatedMu.Lock()
	defer c.terminatedMu.Unlock()
	_, ok := c.terminated[id]
	if ok {
		delete(c.terminated, id)
	}
	return ok
}

type provider struct {
	*cloud
	kind string
}

type settings struct {
	URL        string           `yaml:"url" doc:"OpenAI-compatible cloud gateway for image and video generation." example:"https://cloud-gateway.example.org" app:"true"`
	Key        string           `yaml:"api-key-env" doc:"Environment variable holding the gateway API key." example:"STUDIO_CLOUD_API_KEY"`
	Limit      int              `yaml:"daily-limit" min:"1" max:"10000" doc:"Daily cloud generation limit per account for Chat, MCP and Dream (direct composer/item runs are uncounted)." example:"10" app:"true"`
	Hosts      []string         `yaml:"media-hosts" doc:"Allowed hosts for downloading cloud-generated media." example:"[media.example.org]" app:"true"`
	Credits    []creditSource   `yaml:"text-credits" doc:"Optional text provider balance endpoints."`
	Dashboards []dashboard      `yaml:"dashboards" doc:"Optional links to provider usage pages."`
	GrokUsage  *grokUsageSource `yaml:"grok-usage" doc:"Optional weekly credit check; falls back locally past 80% usage."`
	Fallback   struct {
		Image string `yaml:"image" options:"models:image" doc:"Local fallback image model when cloud work is refused or capped." example:"image-model" app:"true"`
		Video string `yaml:"video" options:"models:video" doc:"Local fallback video model when cloud work is refused or capped." example:"video-model" app:"true"`
	} `yaml:"fallback" doc:"Optional local fallback models for Chat, MCP and Dream."`
	Chat *chatGateway `yaml:"chat" doc:"Optional OpenAI-compatible gateway for cloud/ chat models."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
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
	// Large cloud video downloads (up to 128 MiB) must not be cut off by the 90s API client timeout;
	// each download is bounded by its own request context instead.
	download, err := remote.New(cfg.URL, key, 0)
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
	shared := &plugin.Cloud{}
	if cfg.Chat != nil {
		if shared, err = cfg.Chat.cloud(deps.Store); err != nil {
			return plugin.Contribution{}, err
		}
	}
	c := &cloud{studio: deps.Context, db: deps.Store, client: client, download: download, limit: cfg.Limit, hosts: cfg.Hosts,
		fallback: fallback, grok: grok, listed: &gatewayModels{client: client}}
	shared.Generation = func(id string) (queue.Capabilities, bool) {
		for _, kind := range []string{"image", "video"} {
			if matches(kind, id) {
				return capabilities(kind, id), true
			}
		}
		return queue.Capabilities{}, false
	}
	shared.GenerationModels = func(ctx context.Context) ([]string, error) {
		listed, err := c.listed.list(ctx)
		ids := []string{}
		for _, m := range listed {
			if matches("image", m.ID) || matches("video", m.ID) {
				ids = append(ids, m.ID)
			}
		}
		return ids, err
	}
	shared.Usage = func(ctx context.Context, account int64) (int, int, error) {
		q, err := c.quota(ctx, account, time.Now().UTC())
		return q.Used, q.Limit, err
	}
	migrations, _ := fs.Sub(migration, "migrations")
	return plugin.Contribution{Migrations: migrations, Cloud: shared,
		Jobs: map[string]queue.Provider{"image": provider{c, "image"}, "video": provider{c, "video"}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/fallbacks", Handler: c.fallbacks},
			{Method: "GET", Path: "/models", Handler: c.models},
			{Method: "GET", Path: "/usage", Handler: c.usage},
			{Method: "GET", Path: "/text-credits", Handler: credits.serve},
		},
	}, nil
}

func matches(kind, model string) bool {
	prefix := radiance.CloudFamily + "-" + kind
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
		Prompt     string
		N          *int
		Resolution string
	}
	if json.Unmarshal(j.Request, &request) != nil || strings.TrimSpace(request.Prompt) == "" || (request.N != nil && *request.N != 1) {
		return fmt.Errorf("%w: cloud jobs require a prompt and make one result", queue.ErrInvalidJob)
	}
	if !takes(capabilities(p.kind, j.Model), j.References) {
		return queue.FieldError{Field: "request.references", Err: fmt.Errorf("%w: %s doesn't take these references", queue.ErrInvalidJob, radiance.CloudModelName(j.Model))}
	}
	if r := request.Resolution; r != "" && !slices.Contains(resolutionsFor(j.Model, j.References), r) {
		return queue.FieldError{Field: "request.resolution", Err: fmt.Errorf("%w: %s doesn't make %s here", queue.ErrInvalidJob, radiance.CloudModelName(j.Model), r)}
	}
	if !limited(j) {
		return nil
	}
	day := j.CreatedAt / 86400000
	var n int
	err := tx.QueryRowContext(ctx, `INSERT INTO cloud_usage VALUES(?1,?2,?4)
		ON CONFLICT(account_id,day) DO UPDATE SET count=count+?4 WHERE count+?4 <= ?3
		RETURNING count`, j.AccountID, day, p.limit, p.Credits(j)).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return queue.ErrDailyLimit
	}
	return err
}
func (provider) Credits(store.Job) int { return 1 }

// limited reports whether the daily limit and the fallbacks apply to a job: they do to work Chat,
// MCP and Dream start, but what a person starts from Studio's screens (the composer, an item's
// Animate or Recreate, Compare) runs on the cloud model they chose, uncounted, or fails with the
// provider's reason.
func limited(j store.Job) bool { return slices.Contains([]string{"chat", "mcp", "dream"}, j.Origin) }
func (c *cloud) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["cloudModels"] {
		plugin.Problem(w, 403, "Your group does not grant cloud model access")
		return
	}
	listed, err := c.listed.list(r.Context())
	if err != nil {
		plugin.Problem(w, 502, "Could not load cloud models")
		return
	}
	items := []generationModel{}
	for _, m := range listed {
		id := m.ID
		for _, kind := range []string{"image", "video"} {
			if matches(kind, id) {
				items = append(items, generationModel{ID: id, Name: radiance.CloudModelName(id), Kind: kind, Family: radiance.CloudFamily,
					Capabilities: capabilities(kind, id), Qualities: qualities[id], Resolutions: resolutions[id]})
			}
		}
	}
	plugin.JSON(w, 200, map[string]any{"data": items})
}

// generationModel is a cloud generation model, what it takes and the qualities and resolutions it
// offers beyond its default.
type generationModel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	// Family is the key the model's prompting guide is filed under.
	Family       string             `json:"family"`
	Capabilities queue.Capabilities `json:"capabilities"`
	Qualities    []string           `json:"qualities,omitempty"`
	Resolutions  []string           `json:"resolutions,omitempty"`
}

// qualities are the quality choices a Grok model takes; it picks one itself when given none.
var qualities = map[string][]string{"grok-imagine-image-2.0": {"low", "medium"}}

// resolutions are the resolutions a Grok model takes, as xAI documents them; it picks one itself
// when given none.
var resolutions = map[string][]string{
	"grok-imagine-image-2.0":      {"1k", "2k"},
	"grok-imagine-video":          {"480p", "720p"},
	"grok-imagine-video-1.5":      {"480p", "720p", "1080p"},
	"grok-imagine-video-1.5-lite": {"480p", "720p", "1080p"},
}

// resolutionsFor are the resolutions a job may ask of a model: a video that ends on a picture
// makes at most 720p.
func resolutionsFor(model string, refs []store.Reference) []string {
	if slices.ContainsFunc(refs, func(r store.Reference) bool { return r.Role == "end" }) {
		return slices.DeleteFunc(slices.Clone(resolutions[model]), func(r string) bool { return r == "1080p" })
	}
	return resolutions[model]
}

// capabilities are what a Grok model takes, which the gateway doesn't list: Image 2.0 edits one
// picture; a video starts from a picture and lasts 1 to 15 seconds at 24 fps, Video 1.5 and its
// tiers add sound, and only 1.5 itself also ends on a picture.
func capabilities(kind, id string) queue.Capabilities {
	if kind == "image" {
		if id == "grok-imagine-image-2.0" {
			return queue.Capabilities{Kind: kind, Edit: true, References: 1}
		}
		return queue.Capabilities{Kind: kind}
	}
	return queue.Capabilities{Kind: kind, References: 1, StartFrame: true, EndFrame: id == "grok-imagine-video-1.5",
		Audio: strings.HasPrefix(id, "grok-imagine-video-1.5"), Length: &queue.VideoLength{MinFrames: 25, MaxFrames: 361, FrameStep: 24, FPS: 24}}
}

// takes says whether a Grok model takes a job's references: a picture to edit, or a video's start
// and, where it ends on one, end picture.
func takes(c queue.Capabilities, refs []store.Reference) bool {
	roles := map[string]int{}
	for _, ref := range refs {
		roles[ref.Role]++
	}
	if c.Kind == "image" {
		return roles["reference"] == len(refs) && len(refs) <= c.References
	}
	ends := 0
	if c.EndFrame {
		ends = 1
	}
	return roles["start"]+roles["end"] == len(refs) && roles["start"] <= 1 && roles["end"] <= ends
}

// fallbackModel is the local model that takes a kind of cloud work.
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
			items = append(items, fallbackModel{kind, model})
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
	q := quotaStatus{ResetsAt: queue.CloudResetsAt(now)}
	err := c.db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT coalesce((SELECT count FROM cloud_usage WHERE account_id=?1 AND day=?2),0), ?3`, id, now.Unix()/86400, c.limit).
			Scan(&q.Used, &q.Limit)
	})
	return q, err
}
