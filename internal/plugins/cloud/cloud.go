// Package cloud makes images and videos, and answers as text models, through a cloud gateway: which models it offers,
// its limits and spending, and when a job goes to a local model instead.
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
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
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

// grokQuota is the usage meter grok-usage reads, as cloud_models.json names it.
const grokQuota = "grok"

// mediaHosts are where a model's results are downloaded from. With grok-usage set, a gateway's own
// names may stand for the models that draw on it, so theirs are always allowed.
func (c *cloud) mediaHosts(card modelnames.CloudCard) []string {
	hosts := append(slices.Clone(c.hosts), card.MediaHosts...)
	if c.grok != nil {
		hosts = append(hosts, modelnames.QuotaHosts(grokQuota)...)
	}
	return hosts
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

// The queue goes without what a provider's methods don't offer, so one that no longer fits must not compile.
var (
	_ queue.AccountProvider  = provider{}
	_ queue.FallbackProvider = provider{}
)

type options struct {
	URL        string           `yaml:"url" doc:"OpenAI-compatible gateway for cloud images and videos." example:"https://cloud-gateway.example.org" app:"true" required:"true"`
	KeyEnv     string           `yaml:"api-key-env" doc:"Environment variable holding the media gateway API key." example:"STUDIO_CLOUD_API_KEY"`
	Hosts      []string         `yaml:"media-hosts" doc:"Extra hostnames Studio may download cloud media from. Grok's are always allowed." example:"[media.example.org]" app:"true"`
	Credits    []creditSource   `yaml:"text-credits" doc:"Optional provider credit balance endpoints (DeepSeek or Refuseless)."`
	Dashboards []dashboard      `yaml:"dashboards" doc:"Optional links to provider billing and usage dashboards."`
	GrokUsage  *grokUsageSource `yaml:"grok-usage" doc:"Optional Grok weekly quota check via CLIProxyAPI."`
	Chat       *chatGateway     `yaml:"chat" doc:"Optional OpenAI-compatible gateway for cloud text and embeddings."`
}

func (Plugin) Settings() any { return &options{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg options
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
		// Without a store, as when only the configuration is read, nothing is recorded.
		var samples *statistics.Store
		if deps.Store != nil {
			samples = deps.Store.Statistics
		}
		if shared, text, err = cfg.Chat.cloud(samples); err != nil {
			return plugin.Contribution{}, err
		}
	}
	c := &cloud{db: deps.Store, client: client, download: download, hosts: cfg.Hosts,
		grok: grok, listed: listed, embedders: shared.Embedders}
	var connections []plugin.Connection
	var jobs map[string]queue.Provider
	var tasks []func(context.Context)
	if hasMedia {
		shared.Generation = func(id string) (capability.Set, bool) {
			if kind, ok := c.knownKind(id); ok {
				return capabilities(c.card(context.Background(), kind, id)), true
			}
			return capability.Set{}, false
		}
		shared.Kind = c.listed.kind
		shared.Resolutions = func(id string) []string {
			kind, _ := c.knownKind(id)
			return c.card(context.Background(), kind, id).Resolutions
		}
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
		connections = append(connections, plugin.Connection{Name: "Cloud", URL: cfg.URL, Uses: "Media Gateway",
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
	if kind := modelnames.HostedKind(id); kind != "" {
		return kind, true
	}
	for _, m := range c.listed.cached() {
		if m.ID == id {
			if k := mediaKind(m); k != "" {
				return k, true
			}
			return "", false
		}
	}
	if k := modelnames.CloudKind(id); k != "" {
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

func (p provider) Authorize(ctx context.Context, a accounts.Account, model string) error {
	if !a.Access.Features["cloudModels"] {
		return accounts.FeatureError("cloudModels")
	}
	kind, ok := p.modelKind(ctx, model)
	if !ok || kind != p.kind {
		return accounts.ErrModelAccess
	}
	if !a.Access.Features["uncensoredModels"] && p.db != nil {
		restricted, err := p.db.Models.RestrictedModel(ctx, model)
		if err != nil {
			return err
		}
		if restricted {
			return accounts.ErrModelAccess
		}
	}
	return nil
}
func (p provider) Admit(ctx context.Context, tx *sql.Tx, j jobs.Job) error {
	var request struct {
		Prompt     string
		N          *int
		Resolution string
	}
	if json.Unmarshal(j.Request, &request) != nil || strings.TrimSpace(request.Prompt) == "" || (request.N != nil && *request.N != 1) {
		return fmt.Errorf("%w: cloud jobs require a prompt and make one result", failures.ErrInvalidJob)
	}
	card := p.card(ctx, p.kind, j.Model)
	if !takes(capabilities(card), j.References) {
		return failures.FieldError{Field: "request.references", Err: fmt.Errorf("%w: %s doesn't take these references", failures.ErrInvalidJob, modelnames.FromCloudID(j.Model))}
	}
	allowed := resolutionsFor(card, j.References)
	if r := request.Resolution; r != "" && allowed != nil && !slices.Contains(allowed, r) {
		return failures.FieldError{Field: "request.resolution", Err: fmt.Errorf("%w: %s doesn't make %s here", failures.ErrInvalidJob, modelnames.FromCloudID(j.Model), r)}
	}
	return nil
}

// limited reports whether a job runs locally once the provider's quota is nearly used: work Chat,
// MCP and Dream start does. What a person starts from Studio's screens (the composer, an item's
// Animate or Recreate, Compare) runs on the cloud model they chose, and falls back only when the
// provider's account or billing limit is reached or its retries are spent. So does a liked draft's
// upgrade, as another model would make another picture.
func limited(j jobs.Job) bool {
	return !j.Unseen() && slices.Contains([]string{"chat", "mcp", "dream"}, j.Origin)
}

type generationModels struct {
	Data []generationModel `json:"data"`
}

func (c *cloud) models(ctx context.Context, a accounts.Account, _ plugin.None) (generationModels, error) {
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
	unreviewed, err := c.db.Models.Unreviewed(ctx, "models")
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	}
	disabled, err := c.db.Models.Disabled(ctx, "models")
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	}
	var restricted *models.Restricted
	if !a.Access.Features["uncensoredModels"] {
		restricted, err = c.db.Models.RestrictedModels(ctx)
		if err != nil {
			return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read restricted models")
		}
	}
	promptings, err := c.db.Models.Promptings(ctx)
	if err != nil {
		return generationModels{}, plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's guides")
	}
	nameOf := modelnames.Namer(ctx, c.db.Models)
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
		family := modelnames.CloudFamilyOf(id)
		card := c.card(ctx, kind, id)
		takes := capabilities(card)
		takes.Cuts = promptings.Of(radiance.Kin(nil, id)).Cuts
		items = append(items, generationModel{ID: id, Name: nameOf(id), Kind: kind, Family: family, FamilyName: modelnames.FromID(family),
			Capabilities: takes, Aspects: card.Aspects, Qualities: card.Qualities, Resolutions: card.Resolutions, Unreviewed: unreviewed[id], Disabled: disabled[id]})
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
func (c *cloud) embeddingModels(ctx context.Context, a accounts.Account, _ plugin.None) (embeddingModels, error) {
	if a.Role != accounts.Administrator {
		return embeddingModels{}, plugin.Refuse(http.StatusForbidden, "Administrator access required")
	}
	items := []embeddingModel{}
	if c.embedders != nil {
		listed, err := c.embedders(ctx)
		if err != nil {
			return embeddingModels{}, plugin.Refuse(http.StatusBadGateway, "Could not load cloud models")
		}
		for _, m := range listed {
			items = append(items, embeddingModel{m.ID, modelnames.FromCloudID(m.ID)})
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
	Family       string         `json:"family"`
	FamilyName   string         `json:"familyName,omitempty"`
	Capabilities capability.Set `json:"capabilities"`
	// Aspects are the only shapes the model takes, where it lists them.
	Aspects     []string `json:"aspects,omitempty"`
	Qualities   []string `json:"qualities,omitempty"`
	Resolutions []string `json:"resolutions,omitempty"`
	// Unreviewed says no administrator has reviewed its Library record, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
	// Disabled says an administrator turned it off, so choosers leave it out.
	Disabled bool `json:"disabled,omitempty"`
}

// resolutionsFor are the resolutions a job may ask of a model, nil where nothing says.
func resolutionsFor(card modelnames.CloudCard, refs []provenance.Reference) []string {
	if card.EndResolutions != nil && slices.ContainsFunc(refs, func(r provenance.Reference) bool { return r.Role == "end" }) {
		return card.EndResolutions
	}
	return card.Resolutions
}

// card is what a cloud model that makes kind takes: what Studio knows of it, under what its Library
// record says.
func (c *cloud) card(ctx context.Context, kind, id string) modelnames.CloudCard {
	card := modelnames.CloudCardOf(kind, id)
	if c.db == nil {
		return card
	}
	says, err := c.db.Models.CloudSettings(ctx, id)
	if err == nil {
		card, err = card.Over(says)
	}
	if err != nil {
		slog.Warn("Studio could not read a cloud model's Library record", "model", id, "error", err)
	}
	return card
}

// capabilities are what a cloud generation model takes, as Studio's screens and tools read them.
func capabilities(card modelnames.CloudCard) capability.Set {
	takes := capability.Set{Kind: card.Kind, Edit: card.Edit, References: card.References, StartFrame: card.StartFrame, EndFrame: card.EndFrame,
		Audio: card.Audio}
	if l := card.Length; l != nil {
		takes.Length = &capability.VideoLength{MinFrames: l.MinFrames, MaxFrames: l.MaxFrames, FrameStep: l.FrameStep, FPS: l.FPS}
	}
	return takes
}

// takes says whether a cloud model takes a job's references: a picture to edit, or a video's start
// and, where it ends on one, end picture.
func takes(c capability.Set, refs []provenance.Reference) bool {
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
