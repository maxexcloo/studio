// Package plugin defines the contract for compiled Studio extensions. The binary registers
// factories by ID and loads only those enabled in studio.yaml or the app's settings. A factory
// reads its settings and declares contributions without starting work. The host applies
// append-only, lexically ordered SQL migrations before starting background tasks or serving routes.
//
// Plugin routes live below /api/plugins/<id> and require a Studio session. An event's
// name starts with the plugin ID, as its events.Kind gives it, and a job's gains it. Background tasks return when their context is cancelled.
// MCP tool input schemas are JSON Schema documents. MCP transport is a consumer of the
// registered tool definitions.
//
// A plugin names the plugins it can't run without in Needs and reaches any other only through
// Services, never by importing it or reading its tables. Studio's own domains (Library, the assistant's
// writing, Taste, Dream, Chat, Compare and Shares) are interfaces in internal/domains, which answer as
// off while their plugin is. Only what an optional plugin adds (Cloud, Civitai, Reddit, MCP) is a slot of
// functions here, nil without it. Library and the assistant are part of every Studio, not plugins.
// One whose tables name models or LoRAs lists where in References, and Library renames them there with the rest.
//
// Routes serve JSON through Handle, whose compiler-checked types can't drift from the contract
// cmd/studiocontract generates; Raw is for files, streams and headers. An event is declared once,
// with events.Of.
//
// Everything a person can do in Studio is a Chat and MCP tool too, with the screen's access checks
// and wording, unless it makes no sense (credentials, view-only state, what one confirms in person).
// internal/httpapi/mcp_coverage_test.go names each changing route's tool or why it has none. A tool
// that deletes work for good is Destructive.
package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net/url"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/upkeep"
)

type Plugin interface {
	Configure(services Services, settings map[string]any) (Contribution, error)
}

type Services struct {
	// Core is Studio's own domains, each called through its interface: s.Taste().Steering(…). A plugin
	// reads another's data through these, never its tables.
	*domains.Core
	Media     *media.Files
	PublicURL string
	// DataDir is Studio's data directory, for a plugin's own files.
	DataDir string
	// Connected reports whether an account has an open event stream.
	Connected func(account int64) bool
	// Disconnect closes an account's open event streams.
	Disconnect func(account int64)
	// Version is the build's version, "dev" for a local build.
	Version string
	// SingleUser reports whether Studio runs for one person with no sign-in or accounts.
	SingleUser bool
	Tools      map[string]Tool
	Enabled    func(string) bool
	Context    context.Context
	Radiance   *radiance.Client
	// Background paces every background request to Radiance; foreground requests skip it.
	Background *upkeep.Background
	// Agent manages Radiance's files and fleet file; nil without studio.yaml's agent.
	Agent   *agent.Client
	Queue   *queue.Queue
	Store   *store.Store
	Publish func(account int64, event string, payload any) error
	// Cloud is filled in when the Cloud plugin loads, its chat functions only with a chat gateway;
	// its functions stay nil otherwise.
	Cloud *Cloud
	// Models are the vision and embedding models Studio's own AI work uses.
	Models config.Models
	// Switches say which background tasks run.
	Switches config.Background
	// Posts is filled in when the Reddit plugin loads; its function stays nil otherwise.
	Posts *Posts
	// Installs is filled in when a plugin that installs from its site loads; its functions stay
	// nil otherwise.
	Installs *Installs
	// Saves reads what an account saved from each outside site whose plugin is on, by site.
	Saves map[string]SavedReader
	// Servers is filled in when the MCP plugin loads; its function stays nil otherwise.
	Servers *Servers
	// References are where every plugin's tables name models and LoRAs, those that are off included.
	References []Reference
	// Ideas keeps what the ideas every surface comes up with are steered and compared by (Compiler).
	Ideas *ideas.Memory
	// Assistant chooses the chat model that writes next steps.
	Assistant *choosing.Assistant
	// Gallery describes and compares media; nil without gallery models.
	Gallery *gallery.Service
	// Admin is filled in once Studio's server is built.
	Admin *Admin
}

// On reports whether a plugin or part of every Studio is on, false in a test that sets no Enabled.
func (s Services) On(id string) bool { return s.Enabled != nil && s.Enabled(id) }

// StudioModels are Administration › Models' as they stand now, or the ones Studio started with where
// nothing has set them since.
func (s Services) StudioModels() models.Roles {
	if s.Store != nil {
		if models, ok := s.Store.Models.Roles(); ok {
			return models
		}
	}
	return models.Roles(s.Models)
}

// OwnWriter is the text model the account's writing goes to before Studio's: its own, or an
// uncensored version it prefers; empty where Studio's writes (choosing.Assistant.Prefers).
func (s Services) OwnWriter(ctx context.Context, a accounts.Account) choosing.Choice {
	return s.Assistant.Prefers(ctx, s.Radiance, s.Store.Settings, s.Store.Models, a)
}

// WriteFor has the assistant's calls made with ctx write and read images for the account, with its
// OwnWriter first and as it prefers uncensored versions. ctx says already whether anybody waits
// (radiance.WithBackground).
func (s Services) WriteFor(ctx context.Context, a accounts.Account) context.Context {
	versions, err := s.Store.Settings.UncensoredVersions(ctx, a)
	if err != nil {
		slog.Warn("Studio could not read its models' uncensored versions", "error", err)
	}
	return choosing.WithPreferred(choosing.WithVersions(choosing.WithAccount(ctx, a), versions), s.OwnWriter(ctx, a))
}

// OwnWriterOut reports whether err is an outage of the account's OwnWriter, model, which then rests so
// Studio's writes.
func (s Services) OwnWriterOut(ctx context.Context, a accounts.Account, model string, err error) bool {
	return err != nil && ctx.Err() == nil && s.OwnWriter(ctx, a).ID == model && s.Assistant.Rest(model, err)
}

// ImageURLs are the account's media items as data URLs of their thumbnails, for a model that
// reads images, leaving out any purged since.
func (s Services) ImageURLs(ctx context.Context, account int64, ids []int64) ([]string, error) {
	var out []string
	for _, id := range ids {
		item, err := s.Store.Items.Media(ctx, account, id)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		url, err := s.Media.ThumbnailURL(item, 1<<20)
		if err != nil {
			return nil, err
		}
		out = append(out, url)
	}
	return out, nil
}

// Cloud lets Studio write with the Cloud plugin's chat models.
type Cloud struct {
	// Chat answers messages with a cloud chat model through the Cloud plugin's chat gateway.
	Chat func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error)
	// Converse runs a chat turn on a cloud chat model, streaming its reply and tool calls.
	Converse func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error)
	// Models lists the gateway's chat models, each named "cloud/…", with their display names,
	// contexts and whether each reads images.
	Models func(ctx context.Context) ([]radiance.Model, error)
	// Instead is what each thinking level a chat model has refused is asked at in its place, "" for the model's own.
	Instead func(model string) map[string]string
	// Generation is what a cloud generation model makes and takes, and whether the ID names one; nil
	// without the Cloud plugin.
	Generation func(id string) (capability.Set, bool)
	// GenerationModels lists the gateway's image and video models; nil without the Cloud plugin.
	GenerationModels func(ctx context.Context) ([]string, error)
	// Kind is the kind of media a model the gateway lists makes, empty for any other. It answers from
	// the list last read, never asking the gateway; nil without the Cloud plugin.
	Kind func(id string) string
	// Resolutions are those a cloud model takes, smallest first, none where it lists none; nil without
	// the Cloud plugin.
	Resolutions func(id string) []string
	// Quota is the share of the provider's quota used, from 0 to 100, and when it resets; ok is false
	// where the provider reports none. nil without the Cloud plugin.
	Quota func(ctx context.Context) (used float64, resets time.Time, ok bool)
	// Gateway answers embeddings on the chat gateway for radiance.Client, and Embedders lists its
	// models that embed both text and images.
	Gateway   *radiance.Client
	Embedders func(ctx context.Context) ([]radiance.Model, error)
	// Traffic is what the chat gateway has measured of each model; nil unless it shares its metrics.
	Traffic func(ctx context.Context) ([]Traffic, error)
}

// Traffic is a cloud model's requests from every client of the chat gateway since it started.
type Traffic struct {
	Model string `json:"model"`
	// ModelName is the model as people read it, which the API fills in.
	ModelName string `json:"modelName,omitempty"`
	Requests  int64  `json:"requests"`
	// ErrorRate is the share of requests that failed, from 0 to 1.
	ErrorRate    float64  `json:"errorRate"`
	LatencyMs    *float64 `json:"latencyMs,omitempty"`
	TTFTMs       *float64 `json:"ttftMs,omitempty"`
	DecodeTPS    *float64 `json:"decodeTps,omitempty"`
	InputTokens  int64    `json:"inputTokens"`
	OutputTokens int64    `json:"outputTokens"`
	CachedTokens int64    `json:"cachedTokens"`
	CostUSD      float64  `json:"costUsd"`
}

// Installs lets Library install from a site's link without depending on its plugin.
type Installs struct {
	// Civitai installs what a Civitai page or download link names, for Library's install.
	Civitai func(ctx context.Context, a accounts.Account, link *url.URL) (agent.Download, error)
}

// Posts lets core tools import a site's post from its link without depending on its plugin.
type Posts struct {
	// Import saves the images and videos of the post a link names, and whether the link names one.
	// Items beside an error are those that arrived while others failed.
	Import func(ctx context.Context, a accounts.Account, link string) ([]items.Media, bool, error)
}

// Servers lets Chat call the tools of an account's outside MCP servers.
type Servers struct {
	// Tools are the tools of the account's servers among ids, by the names Chat offers them under,
	// and the names of the servers that didn't answer.
	Tools func(ctx context.Context, a accounts.Account, ids []string) (tools map[string]Tool, away []string, err error)
	// Allow lets Chat call the tool it offers by name among ids's servers without asking first.
	Allow func(ctx context.Context, a accounts.Account, ids []string, name string) error
}

type Contribution struct {
	Mounts     []Mount
	Init       func(context.Context) error
	Prepare    queue.Prepare
	Expand     queue.Prepare
	Routes     []Route
	Observe    map[string]func(int64, any)
	Migrations fs.FS
	Tools      map[string]Tool
	Jobs       map[string]queue.Provider
	Tasks      []func(context.Context)
	// Connections are the outside services the plugin reaches, for Administration › Connections.
	Connections []Connection
	// Core marks a part of every Studio (Library, the assistant): it can't be turned off, isn't listed as a plugin
	// and serves below /api/<id>. Load sets it.
	Core bool
	// Offers are the domains the part keeps, which Load gives every other part as Services.Core.
	domains.Offers
	Cloud    *Cloud
	Posts    *Posts
	Installs *Installs
	Servers  *Servers
	// Saved reads what an account saved from the plugin's site, for Services.Saves under its ID.
	Saved SavedReader
}

// Connection is an outside service Studio reaches: its name, where it is, what uses it (a row's label), the settings that
// say how to reach it, and whether it answers (its error is shown to administrators only).
type Connection struct {
	Name     string
	URL      string
	Uses     string
	Settings []string
	// Key names the environment variable holding its key, if it takes one.
	Key    string
	Health func(context.Context) error
}

// Mount supplies a protocol handler with its own authentication.
type Mount struct {
	Pattern string
	Methods []string // Supported methods when the protocol handler dispatches a path-only mount.
	Handler Handler
}

type Route struct {
	Method  string
	Path    string
	Handler Handler
}

// Tool is an action Chat and MCP clients call. Names are lowercase snake_case; titles are
// Title Case.
type Tool struct {
	Title   string
	Mutates bool
	// Destructive marks a tool that deletes work or an account, or resets what Studio learnt. Chat never offers
	// one; MCP clients ask the user first.
	Destructive bool
	// Asks says a call, by its arguments, is risky enough that Chat holds it until the person allows it:
	// a restart, or a change to who may do what. Nil never asks.
	Asks func(json.RawMessage) bool
	// Admin limits a tool to Studio administrators.
	Admin bool
	// ReturnsImages marks a tool whose result is Images for the model to look at, so chat offers it
	// only to a model that reads images.
	ReturnsImages bool
	MCPOnly       bool
	Description   string
	InputSchema   json.RawMessage
	// AdminSchema replaces InputSchema for administrators, who may name more.
	AdminSchema json.RawMessage
	Call        func(context.Context, accounts.Account, json.RawMessage) (any, error)
}

// Schema is the input schema an account sees.
func (t Tool) Schema(admin bool) json.RawMessage {
	if admin && t.AdminSchema != nil {
		return t.AdminSchema
	}
	return t.InputSchema
}

// Images is a tool result that carries pictures for a client model to look at, beside a JSON
// value. Only MCP can return it.
type Images struct {
	Value  any
	Images []Image
}

type Image struct {
	MIME string
	Data []byte
}

// Allowed reports whether an account may see and call a tool.
func (t Tool) Allowed(a accounts.Account) bool {
	return !t.Admin || a.Role == accounts.Administrator
}

// Load configures the enabled plugins, offering Studio's core tools beside theirs.
func Load(ctx context.Context, registered map[string]Plugin, configs map[string]config.Plugin, services Services, hub *events.Hub,
	core func(Services) map[string]Tool) (map[string]Contribution, error) {
	loaded := make(map[string]Contribution)
	services.Publish = hub.Publish
	services.Connected = hub.HasConnections
	services.Disconnect = hub.DisconnectAccount
	ids, err := order(registered, configs)
	if err != nil {
		return nil, err
	}
	services.share(registered, configs)
	if err := needs(registered, services.Enabled); err != nil {
		return nil, err
	}
	services.Tools = core(services)
	var migrations []database.PluginMigrations
	for _, id := range ids {
		cfg := configs[id]
		deps := services
		deps.Context = ctx
		part, err := configure(registered, id, cfg, deps)
		if err != nil {
			return nil, err
		}
		part.Core = isCore(registered[id])
		services.Core.Add(part.Offers)
		if part.Cloud != nil {
			*services.Cloud = *part.Cloud
			if services.Queue != nil {
				services.Queue.SetCloud(part.Cloud.Kind, part.Cloud.Resolutions)
			}
		}
		if part.Posts != nil {
			*services.Posts = *part.Posts
		}
		if part.Installs != nil {
			*services.Installs = *part.Installs
		}
		if part.Servers != nil {
			*services.Servers = *part.Servers
		}
		if part.Saved != nil {
			services.Saves[id] = part.Saved
		}
		if part.Migrations != nil {
			migrations = append(migrations, database.PluginMigrations{Plugin: id, Source: part.Migrations})
		}
		for name, tool := range part.Tools {
			if _, exists := services.Tools[name]; exists {
				return nil, fmt.Errorf("plugin %s registered duplicate tool %s", id, name)
			}
			services.Tools[name] = tool
		}
		for event, observe := range part.Observe {
			hub.Observe(event, observe)
		}
		loaded[id] = part
	}
	if err := services.Store.MigratePlugins(ctx, migrations); err != nil {
		return nil, err
	}
	for _, id := range slices.Sorted(maps.Keys(loaded)) {
		if init := loaded[id].Init; init != nil {
			if err := init(ctx); err != nil {
				return nil, fmt.Errorf("initialise plugin %s: %w", id, err)
			}
		}
	}
	return loaded, nil
}

// order lists the parts of every Studio, then the enabled plugins, each A–Z but after the plugins it
// needs, whose tables its migrations may read. A part of every Studio can't be configured.
func order(registered map[string]Plugin, configs map[string]config.Plugin) ([]string, error) {
	var core, on []string
	for _, id := range slices.Sorted(maps.Keys(registered)) {
		if isCore(registered[id]) {
			if _, ok := configs[id]; ok {
				return nil, fmt.Errorf("plugins.%s: %s is part of every Studio", id, id)
			}
			core = append(core, id)
		}
	}
	var add func(id string)
	add = func(id string) {
		if !configs[id].Enabled || slices.Contains(on, id) {
			return
		}
		if p, ok := registered[id].(dependent); ok {
			for _, need := range p.Needs() {
				add(need)
			}
		}
		on = append(on, id)
	}
	for _, id := range slices.Sorted(maps.Keys(configs)) {
		add(id)
	}
	return append(core, on...), nil
}

// core is a part of every Studio rather than a plugin, which Core says.
type core interface{ Core() bool }

func isCore(p Plugin) bool {
	c, ok := p.(core)
	return ok && c.Core()
}

// share gives every plugin the same domains and empty slots for what optional plugins offer, which
// each owner fills in as it loads, says which plugins (and parts of every Studio) are on, and gathers where
// the tables of all of them name models.
func (s *Services) share(registered map[string]Plugin, configs map[string]config.Plugin) {
	s.Core = &domains.Core{}
	s.Cloud, s.Posts, s.Servers, s.Installs = &Cloud{}, &Posts{}, &Servers{}, &Installs{}
	s.Saves = map[string]SavedReader{}
	s.References = references(registered)
	s.Enabled = func(id string) bool { return configs[id].Enabled || isCore(registered[id]) }
}

// Migrate applies the migrations of every enabled plugin (and every core part) in one transaction.
func Migrate(ctx context.Context, db *store.Store, registered map[string]Plugin, configs map[string]config.Plugin, services Services) error {
	ids, err := order(registered, configs)
	if err != nil {
		return err
	}
	services.Store = db
	services.share(registered, configs)
	if err := needs(registered, services.Enabled); err != nil {
		return err
	}
	services.Publish = func(int64, string, any) error { return nil }
	var migrations []database.PluginMigrations
	for _, id := range ids {
		part, err := configure(registered, id, configs[id], services)
		if err != nil {
			return err
		}
		if part.Migrations != nil {
			migrations = append(migrations, database.PluginMigrations{Plugin: id, Source: part.Migrations})
		}
	}
	return db.MigratePlugins(ctx, migrations)
}

// Check configures every enabled plugin and core part as Load does, without migrating, starting or
// serving anything, and returns what each contributes.
func Check(registered map[string]Plugin, configs map[string]config.Plugin, services Services) (map[string]Contribution, error) {
	ids, err := order(registered, configs)
	if err != nil {
		return nil, err
	}
	services.share(registered, configs)
	if err := needs(registered, services.Enabled); err != nil {
		return nil, err
	}
	services.Publish = func(int64, string, any) error { return nil }
	parts := map[string]Contribution{}
	for _, id := range ids {
		part, err := configure(registered, id, configs[id], services)
		if err != nil {
			return nil, err
		}
		part.Core = isCore(registered[id])
		parts[id] = part
	}
	return parts, nil
}

// needs refuses an enabled plugin whose needs are off.
func needs(registered map[string]Plugin, enabled func(string) bool) error {
	for _, id := range slices.Sorted(maps.Keys(registered)) {
		p, ok := registered[id].(dependent)
		if !ok || !enabled(id) {
			continue
		}
		for _, need := range p.Needs() {
			if !enabled(need) {
				return fmt.Errorf("plugins.%s: needs plugins.%s.enabled", id, need)
			}
		}
	}
	return nil
}

func configure(registered map[string]Plugin, id string, cfg config.Plugin, deps Services) (Contribution, error) {
	factory := registered[id]
	if factory == nil {
		return Contribution{}, fmt.Errorf("plugins.%s.enabled: plugin is unavailable in this Studio binary", id)
	}
	part, err := factory.Configure(deps, cfg.Settings)
	if env, ok := errors.AsType[*EnvError](err); ok && env.Name == "" {
		env.Name = config.Variable("plugins." + id + "." + env.Field)
	}
	if err != nil {
		return Contribution{}, fmt.Errorf("plugins.%s: %w", id, err)
	}
	return part, nil
}

// SettingTypes describes each registered plugin for config.Settings.
func SettingTypes(registered map[string]Plugin) map[string]config.PluginType {
	types := map[string]config.PluginType{}
	for id, p := range registered {
		if isCore(p) {
			continue
		}
		var t config.PluginType
		if s, ok := p.(Settable); ok {
			t.Settings = s.Settings()
		}
		if o, ok := p.(interface{ On() bool }); ok {
			t.On = o.On()
		}
		if d, ok := p.(interface{ Description() string }); ok {
			t.Description = d.Description()
		}
		if d, ok := p.(dependent); ok {
			t.Needs = d.Needs()
		}
		types[id] = t
	}
	return types
}

// Settable is a plugin with settings; Settings returns a pointer to their zero struct, whose
// fields document themselves (config.Setting).
type Settable interface {
	Settings() any
}

// dependent is a plugin that can't run without others, which Needs names. One it only works better
// with is asked for with Services.Enabled instead.
type dependent interface {
	Needs() []string
}

func AddProviders(providers map[string]queue.Provider, loaded map[string]Contribution) {
	for id, part := range loaded {
		for name, provider := range part.Jobs {
			providers[id+"."+name] = provider
		}
	}
}
