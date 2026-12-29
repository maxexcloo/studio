package cloud

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"strings"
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

func (Plugin) Description() string {
	return "Makes images and videos with cloud models."
}

type cloud struct {
	db       *store.Store
	client   *remote.Client
	download *remote.Client
	hosts    []string
	grok     *grokUsage
	listed   *gatewayModels
	// embedders lists the chat gateway's embedding models; nil without one.
	embedders func(context.Context) ([]radiance.Model, error)
}

// grokMediaHosts are xAI's CDN hosts for Grok image and video results, allowed automatically
// whenever Grok is configured or a Grok model runs.
var grokMediaHosts = []string{"imagine-public.x.ai", "vidgen.x.ai"}

func (c *cloud) mediaHosts(model string) []string {
	if !isGrokModel(model) && c.grok == nil {
		return c.hosts
	}
	return append(slices.Clone(c.hosts), grokMediaHosts...)
}

func (c *cloud) downloadClient() *remote.Client {
	if c.download != nil {
		return c.download
	}
	return c.client
}

type provider struct {
	*cloud
	kind string
}

type settings struct {
	URL        string           `yaml:"url" doc:"OpenAI-compatible gateway for cloud images and videos." example:"https://cloud-gateway.example.org" app:"true" required:"true"`
	KeyEnv     string           `yaml:"api-key-env" doc:"Environment variable holding the media gateway API key." example:"STUDIO_CLOUD_API_KEY"`
	Hosts      []string         `yaml:"media-hosts" doc:"Extra hostnames Studio may download cloud media from. Grok's are always allowed." example:"[media.example.org]" app:"true"`
	Credits    []creditSource   `yaml:"text-credits" doc:"Optional provider credit balance endpoints (DeepSeek or Refuseless)."`
	Dashboards []dashboard      `yaml:"dashboards" doc:"Optional links to provider billing and usage dashboards."`
	GrokUsage  *grokUsageSource `yaml:"grok-usage" doc:"Optional Grok weekly quota check via CLIProxyAPI."`
	Chat       *chatGateway     `yaml:"chat" doc:"Optional OpenAI-compatible gateway for cloud text and embeddings."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	hasMedia := strings.TrimSpace(cfg.URL) != ""
	hasChat := cfg.Chat != nil && strings.TrimSpace(cfg.Chat.URL) != ""
	if !hasMedia && !hasChat {
		if cfg.Chat != nil {
			if _, err := remote.New(cfg.Chat.URL, "", 90*time.Second); err != nil {
				return plugin.Contribution{}, fmt.Errorf("chat.url: %w", err)
			}
		}
		return plugin.Contribution{}, fmt.Errorf("url: %w", errors.New("set a media gateway URL or chat gateway URL"))
	}
	var client, download *remote.Client
	var listed *gatewayModels
	if hasMedia {
		if _, err := remote.New(cfg.URL, "", 90*time.Second); err != nil {
			return plugin.Contribution{}, fmt.Errorf("url: %w", err)
		}
		key, err := plugin.Env("api-key-env", cfg.KeyEnv)
		if err != nil {
			return plugin.Contribution{}, err
		}
		client, err = remote.New(cfg.URL, key, 90*time.Second)
		if err != nil {
			return plugin.Contribution{}, fmt.Errorf("url: %w", err)
		}
		// Large cloud video downloads (up to 128 MiB) must not be cut off by the 90s API client timeout;
		// each download is bounded by its own request context instead.
		download, err = remote.New(cfg.URL, key, 0)
		if err != nil {
			return plugin.Contribution{}, err
		}
		listed = &gatewayModels{client: client}
	}
	grok, err := newGrokUsage(cfg.GrokUsage)
	if err != nil {
		return plugin.Contribution{}, err
	}
	credits, err := newCreditCache(cfg.Credits, cfg.Dashboards, grok)
	if err != nil {
		return plugin.Contribution{}, err
	}
	shared := &plugin.Cloud{}
	var text func(context.Context) error
	if cfg.Chat != nil {
		if shared, text, err = cfg.Chat.cloud(deps.Store); err != nil {
			return plugin.Contribution{}, err
		}
	}
	c := &cloud{db: deps.Store, client: client, download: download, hosts: cfg.Hosts,
		grok: grok, listed: listed, embedders: shared.Embedders}
	var connections []plugin.Connection
	var jobs map[string]queue.Provider
	var tasks []func(context.Context)
	if hasMedia {
		shared.Generation = func(id string) (queue.Capabilities, bool) {
			if kind, ok := c.knownKind(id); ok {
				return capabilities(kind, id), true
			}
			return queue.Capabilities{}, false
		}
		shared.Kind = c.listed.kind
		shared.Resolutions = func(id string) []string { return resolutions[id] }
		shared.GenerationModels = func(ctx context.Context) ([]string, error) {
			listed, err := c.listed.list(ctx)
			ids := []string{}
			for _, m := range listed {
				if mediaKind(m) != "" {
					ids = append(ids, m.ID)
				}
			}
			return ids, err
		}
		shared.Quota = grok.quota
		// Read the list at start, so Kind knows it before anyone opens a model picker.
		tasks = append(tasks, func(ctx context.Context) {
			if _, err := listed.list(ctx); err != nil && ctx.Err() == nil {
				slog.Warn("Studio could not list the cloud's models", "error", err)
			}
		})
		jobs = map[string]queue.Provider{"image": provider{c, "image"}, "video": provider{c, "video"}}
		connections = append(connections, plugin.Connection{Name: "Cloud", URL: cfg.URL, Uses: "Media Gateway (Images & Videos)",
			Settings: []string{"plugins.cloud.url", "plugins.cloud.api-key-env"}, Key: cfg.KeyEnv, Health: c.listed.health})
	}
	if text != nil {
		connections = append(connections, plugin.Connection{Name: "Cloud", URL: cfg.Chat.URL, Uses: "Text & Embedding Gateway",
			Settings: []string{"plugins.cloud.chat.url", "plugins.cloud.chat.api-key-env"}, Key: cfg.Chat.KeyEnv, Health: text})
	}
	migrations, _ := fs.Sub(migration, "migrations")
	return plugin.Contribution{Migrations: migrations, Cloud: shared, Connections: connections,
		Jobs: jobs, Tasks: tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: plugin.Handle(c.models)},
			{Method: "GET", Path: "/embedding-models", Handler: plugin.Handle(c.embeddingModels)},
			{Method: "GET", Path: "/text-credits", Handler: plugin.Handle(credits.serve)},
		},
	}, nil
}

func (c *cloud) knownKind(id string) (string, bool) {
	if matchesGrok("image", id) {
		return "image", true
	}
	if matchesGrok("video", id) {
		return "video", true
	}
	for _, m := range c.listed.cached() {
		if m.ID == id {
			if k := mediaKind(m); k != "" {
				return k, true
			}
			return "", false
		}
	}
	if k := mediaKindByID(id); k != "" {
		return k, true
	}
	return "", false
}

func (c *cloud) modelKind(ctx context.Context, id string) (string, bool) {
	if kind, ok := c.knownKind(id); ok {
		return kind, true
	}
	if c.listed != nil && len(c.listed.cached()) == 0 {
		if listed, err := c.listed.list(ctx); err == nil {
			for _, m := range listed {
				if m.ID == id {
					if k := mediaKind(m); k != "" {
						return k, true
					}
					return "", false
				}
			}
		}
	}
	return "", false
}

func (p provider) Authorize(ctx context.Context, a store.Account, model string) error {
	if !a.Access.Features["cloudModels"] {
		return store.FeatureError("cloudModels")
	}
	kind, ok := p.modelKind(ctx, model)
	if !ok || kind != p.kind {
		return store.ErrModelAccess
	}
	if !a.Access.Features["uncensoredModels"] && p.db != nil {
		restricted, err := p.db.RestrictedModel(ctx, model)
		if err != nil {
			return err
		}
		if restricted {
			return store.ErrModelAccess
		}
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
	allowed := resolutionsFor(j.Model, j.References)
	if r := request.Resolution; r != "" && (len(allowed) > 0 || isGrokModel(j.Model)) && !slices.Contains(allowed, r) {
		return queue.FieldError{Field: "request.resolution", Err: fmt.Errorf("%w: %s doesn't make %s here", queue.ErrInvalidJob, radiance.CloudModelName(j.Model), r)}
	}
	return nil
}

// limited reports whether a job runs locally once the provider's quota is nearly used: work Chat,
// MCP and Dream start does. What a person starts from Studio's screens (the composer, an item's
// Animate or Recreate, Compare) runs on the cloud model they chose, and falls back only when the
// provider's account or billing limit is reached or its retries are spent. So does a liked draft's
// upgrade, as another model would make another picture.
func limited(j store.Job) bool {
	return !j.Unseen() && slices.Contains([]string{"chat", "mcp", "dream"}, j.Origin)
}

type generationModels struct {
	Data []generationModel `json:"data"`
}

func (c *cloud) models(ctx context.Context, a store.Account, _ plugin.None) (generationModels, error) {
	if !a.Access.Features["cloudModels"] {
		return generationModels{}, plugin.Refuse(http.StatusForbidden, "Your group does not grant cloud model access")
	}
	if c.listed == nil {
		return generationModels{[]generationModel{}}, nil
	}
	listed, err := c.listed.list(ctx)
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusBadGateway, "Could not load cloud models")
	}
	unreviewed, err := c.db.Unreviewed(ctx, "models")
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	}
	disabled, err := c.db.Disabled(ctx, "models")
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	}
	var restricted *store.Restricted
	if !a.Access.Features["uncensoredModels"] {
		restricted, err = c.db.RestrictedModels(ctx)
		if err != nil {
			return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read restricted models")
		}
	}
	nameOf := radiance.ModelNamer(ctx, c.db)
	items := []generationModel{}
	for _, m := range listed {
		id := m.ID
		if restricted.Has(id) {
			continue
		}
		kind := mediaKind(m)
		if kind == "" {
			continue
		}
		family := radiance.CloudFamilyOf(id)
		var aspects []string
		if isGrokModel(id) {
			aspects = shapes[kind]
		}
		items = append(items, generationModel{ID: id, Name: nameOf(id), Kind: kind, Family: family, FamilyName: radiance.ModelName(family),
			Capabilities: capabilities(kind, id), Aspects: aspects, Qualities: qualities[id], Resolutions: resolutions[id], Unreviewed: unreviewed[id], Disabled: disabled[id]})
	}
	return generationModels{items}, nil
}

// embeddingModel is a cloud model that embeds both text and images.
type embeddingModel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type embeddingModels struct {
	Data []embeddingModel `json:"data"`
}

// embeddingModels lists the models an administrator may choose for models.embedding.
func (c *cloud) embeddingModels(ctx context.Context, a store.Account, _ plugin.None) (embeddingModels, error) {
	if a.Role != store.Administrator {
		return embeddingModels{}, plugin.Refuse(http.StatusForbidden, "Administrator access required")
	}
	items := []embeddingModel{}
	if c.embedders != nil {
		listed, err := c.embedders(ctx)
		if err != nil {
			return embeddingModels{}, plugin.Refuse(http.StatusBadGateway, "Could not load cloud models")
		}
		for _, m := range listed {
			items = append(items, embeddingModel{m.ID, radiance.CloudModelName(m.ID)})
		}
	}
	return embeddingModels{items}, nil
}

// generationModel is a cloud generation model, what it takes and the qualities and resolutions it
// offers beyond its default.
type generationModel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	// Family is the key the model's prompting guide is filed under.
	Family       string             `json:"family"`
	FamilyName   string             `json:"familyName,omitempty"`
	Capabilities queue.Capabilities `json:"capabilities"`
	// Aspects are the only shapes the model takes, where it lists them.
	Aspects     []string `json:"aspects,omitempty"`
	Qualities   []string `json:"qualities,omitempty"`
	Resolutions []string `json:"resolutions,omitempty"`
	// Unreviewed says no administrator has reviewed its Library record, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
	// Disabled says an administrator turned it off, so choosers leave it out.
	Disabled bool `json:"disabled,omitempty"`
}

// qualities are the quality choices a Grok model takes; it picks one itself when given none.
var qualities = map[string][]string{"grok-imagine-image-2.0": {"low", "medium"}}

// resolutions are the resolutions a Grok model takes, smallest first, as xAI documents them; it
// picks one itself when given none.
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

// capabilities are what a cloud generation model takes: Grok Imagine models keep their documented
// limits and audio/keyframe support, while other OpenAI-compatible models get sensible defaults.
func capabilities(kind, id string) queue.Capabilities {
	if kind == "image" {
		lower := strings.ToLower(id)
		if id == "grok-imagine-image-2.0" || strings.Contains(lower, "gpt-image") || lower == "dall-e-2" {
			return queue.Capabilities{Kind: kind, Edit: true, References: 1}
		}
		return queue.Capabilities{Kind: kind}
	}
	if isGrokModel(id) {
		return queue.Capabilities{Kind: kind, References: 1, StartFrame: true, EndFrame: id == "grok-imagine-video-1.5",
			Audio: strings.HasPrefix(id, "grok-imagine-video-1.5"), Length: &queue.VideoLength{MinFrames: 25, MaxFrames: 361, FrameStep: 24, FPS: 24}}
	}
	return queue.Capabilities{Kind: kind, References: 1, StartFrame: true}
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
