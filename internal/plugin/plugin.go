// Package plugin defines the contract for compiled Studio extensions. The binary registers
// factories by ID and loads only those enabled in studio.yaml or the app's settings. A factory
// reads its settings and declares contributions without starting work. The host applies
// append-only, lexically ordered SQL migrations before starting background tasks or serving routes.
//
// Plugin routes live below /api/plugins/<id> and require a Studio session. Event and job names
// are prefixed with the plugin ID. Background tasks return when their context is cancelled.
// MCP tool input schemas are JSON Schema documents. MCP transport is a consumer of the
// registered tool definitions.
package plugin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type Plugin interface {
	Configure(services Services, settings map[string]any) (Contribution, error)
}

type Services struct {
	PublishCore func(int64, string, any) error
	Media       *media.Files
	PublicURL   string
	// DataDir is Studio's data directory, for a plugin's own files.
	DataDir string
	// Connected reports whether an account has an open event stream.
	Connected func(account int64) bool
	// Disconnect closes an account's open event streams, forgetting its events when it was removed.
	Disconnect func(account int64, removed bool)
	// Version is the build's version, "dev" for a local build.
	Version  string
	Tools    map[string]Tool
	Enabled  func(string) bool
	Context  context.Context
	Radiance *radiance.Client
	// Background paces every background request to Radiance; foreground requests skip it.
	Background *radiance.Background
	// Agent manages Radiance's files and fleet file; nil without studio.yaml's agent.
	Agent   *agent.Client
	Queue   *queue.Queue
	Store   *store.Store
	Publish func(account int64, event string, payload any) error
	// Library is filled in when Library, part of every Studio, loads.
	Library *Library
	// Cloud is filled in when the Cloud plugin loads, its chat functions only with a chat gateway;
	// its functions stay nil otherwise.
	Cloud *Cloud
	// Models are the vision and embedding models Studio's own AI work uses.
	Models config.Models
	// Switches say which background tasks run.
	Switches config.Background
	// Posts is filled in when the Reddit plugin loads; its function stays nil otherwise.
	Posts *Posts
	// Servers is filled in when the MCP plugin loads; its function stays nil otherwise.
	Servers *Servers
	// Shares is filled in when the Shares plugin loads; its function stays nil otherwise.
	Shares *Shares
	// Taste is filled in when the Taste plugin loads; its function stays nil otherwise.
	Taste *Taste
	// Assistant chooses the chat model that writes next steps.
	Assistant *radiance.Assistant
	// Gallery describes and compares media; nil without gallery models.
	Gallery *gallery.Service
}

// ImageURLs are the account's media items as data URLs of their thumbnails, for a model that
// reads images, leaving out any purged since.
func (s Services) ImageURLs(ctx context.Context, account int64, ids []int64) ([]string, error) {
	var out []string
	for _, id := range ids {
		item, err := s.Store.Media(ctx, account, id)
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
	// Generation is what a cloud generation model makes and takes, and whether the ID names one; nil
	// without the Cloud plugin.
	Generation func(id string) (queue.Capabilities, bool)
	// GenerationModels lists the gateway's image and video models; nil without the Cloud plugin.
	GenerationModels func(ctx context.Context) ([]string, error)
	// Usage is an account's cloud generations today and the daily limit; nil without the Cloud plugin.
	Usage func(ctx context.Context, account int64) (used, limit int, err error)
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

// Posts lets core tools import a site's post from its link without depending on its plugin.
type Posts struct {
	// Import saves the images and videos of the post a link names, and whether the link names one.
	// Items beside an error are those that arrived while others failed.
	Import func(ctx context.Context, a store.Account, link string) ([]store.Media, bool, error)
}

// Servers lets Chat call the tools of an account's outside MCP servers.
type Servers struct {
	// Tools are the tools of the account's servers among ids, by the names Chat offers them under,
	// and the names of the servers that didn't answer.
	Tools func(ctx context.Context, a store.Account, ids []string) (tools map[string]Tool, away []string, err error)
}

// Shares lets core tools link a run's results for people who aren't signed in.
type Shares struct {
	// Run is a public link to the page that shows what a group of jobs has made so far.
	Run func(ctx context.Context, account, group int64) (string, error)
}

// Taste lets core tools hold a prompt to an account's rules.
type Taste struct {
	// Broken is the first word or tag the account never wants that text names, and the first it
	// always wants that text lacks, each "" when none.
	Broken func(ctx context.Context, account int64, text string) (never, missing string, err error)
}

// Library is what the Library plugin offers other plugins.
type Library struct {
	// Download starts a file download and tells administrators how it goes.
	Download func(ctx context.Context, request agent.Request) (agent.Download, error)
	// List and Item are Library's routes for a collection (path value kind) and one record in it
	// (kind and id), for Invoke; Export serves a collection's records as a file.
	List, Item, Export func(http.ResponseWriter, *http.Request, store.Account)
}

type Contribution struct {
	Mounts     []Mount
	Init       func(context.Context) error
	Prepare    queue.Prepare
	Expand     queue.Prepare
	Routes     []Route
	Events     []string
	Observe    map[string]func(int64, any)
	Migrations fs.FS
	Tools      map[string]Tool
	Jobs       map[string]queue.Provider
	Tasks      []func(context.Context)
	// Health asks the outside service the plugin depends on whether it answers, nil for a plugin
	// with none. Its error is shown to administrators only.
	Health  func(context.Context) error
	Library *Library
	Cloud   *Cloud
	Posts   *Posts
	Servers *Servers
	Shares  *Shares
	Taste   *Taste
}

// Mount supplies a protocol handler with its own authentication.
type Mount struct {
	Pattern string
	Methods []string // Supported methods when the protocol handler dispatches a path-only mount.
	Handler http.Handler
}

type Route struct {
	Method  string
	Path    string
	Handler func(http.ResponseWriter, *http.Request, store.Account)
}

// Tool is an action Chat and MCP clients call. Names are lowercase snake_case; titles are
// Title Case.
type Tool struct {
	Title   string
	Mutates bool
	// Destructive marks a tool that deletes work or an account, or resets what Studio learnt. Chat never offers
	// one; MCP clients ask the user first.
	Destructive bool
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
	Call        func(context.Context, store.Account, json.RawMessage) (any, error)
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
func (t Tool) Allowed(a store.Account) bool {
	return !t.Admin || a.Role == store.Administrator
}

// Load configures the enabled plugins, offering Studio's core tools beside theirs.
func Load(ctx context.Context, registered map[string]Plugin, configs map[string]config.Plugin, services Services, hub *events.Hub,
	core func(Services) map[string]Tool) (map[string]Contribution, error) {
	loaded := make(map[string]Contribution)
	services.PublishCore = hub.Publish
	services.Connected = hub.HasConnections
	services.Disconnect = func(account int64, removed bool) {
		if removed {
			hub.DeleteAccount(account)
		} else {
			hub.DisconnectAccount(account)
		}
	}
	services.share(configs)
	if err := needs(registered, configs); err != nil {
		return nil, err
	}
	services.Tools = core(services)
	for _, id := range slices.Sorted(maps.Keys(configs)) {
		cfg := configs[id]
		if !cfg.Enabled {
			continue
		}
		var declared []string
		deps := services
		deps.Context = ctx
		deps.Publish = func(account int64, event string, payload any) error {
			if !slices.Contains(declared, event) {
				return fmt.Errorf("plugin %s has no event %s", id, event)
			}
			return hub.Publish(account, id+"."+event, payload)
		}
		part, err := configure(registered, id, cfg, deps)
		if err != nil {
			return nil, err
		}
		declared = part.Events
		if part.Library != nil {
			*services.Library = *part.Library
		}
		if part.Cloud != nil {
			*services.Cloud = *part.Cloud
		}
		if part.Posts != nil {
			*services.Posts = *part.Posts
		}
		if part.Servers != nil {
			*services.Servers = *part.Servers
		}
		if part.Shares != nil {
			*services.Shares = *part.Shares
		}
		if part.Taste != nil {
			*services.Taste = *part.Taste
		}
		if part.Migrations != nil {
			if err := services.Store.MigratePlugin(ctx, id, part.Migrations); err != nil {
				return nil, err
			}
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
	for _, id := range slices.Sorted(maps.Keys(loaded)) {
		if init := loaded[id].Init; init != nil {
			if err := init(ctx); err != nil {
				return nil, fmt.Errorf("initialise plugin %s: %w", id, err)
			}
		}
	}
	return loaded, nil
}

// share gives every plugin the same empty slots for what plugins offer each other, which each
// owner fills in as it loads, and says which plugins are on.
func (s *Services) share(configs map[string]config.Plugin) {
	s.Library, s.Cloud, s.Posts, s.Servers, s.Shares, s.Taste = &Library{}, &Cloud{}, &Posts{}, &Servers{}, &Shares{}, &Taste{}
	s.Enabled = func(id string) bool { return configs[id].Enabled }
}

// Check configures every enabled plugin as Load does, without migrating, starting or serving
// anything, and returns the Cloud plugin's chat gateway, nil without one.
func Check(registered map[string]Plugin, configs map[string]config.Plugin, services Services) (*Cloud, error) {
	services.share(configs)
	if err := needs(registered, configs); err != nil {
		return nil, err
	}
	services.Publish = func(int64, string, any) error { return nil }
	var cloud *Cloud
	for _, id := range slices.Sorted(maps.Keys(configs)) {
		if !configs[id].Enabled {
			continue
		}
		part, err := configure(registered, id, configs[id], services)
		if err != nil {
			return nil, err
		}
		if part.Cloud != nil {
			cloud = part.Cloud
		}
	}
	return cloud, nil
}

// needs refuses an enabled plugin whose needs are off.
func needs(registered map[string]Plugin, configs map[string]config.Plugin) error {
	for _, id := range slices.Sorted(maps.Keys(configs)) {
		p, ok := registered[id].(dependent)
		if !ok || !configs[id].Enabled {
			continue
		}
		for _, need := range p.Needs() {
			if !configs[need].Enabled {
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
	if err != nil {
		return Contribution{}, fmt.Errorf("plugins.%s: %w", id, err)
	}
	return part, nil
}

// SettingTypes describes each registered plugin for config.Settings.
func SettingTypes(registered map[string]Plugin) map[string]config.PluginType {
	types := map[string]config.PluginType{}
	for id, p := range registered {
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
