package civitai

import (
	"embed"
	"io/fs"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var contents embed.FS

type Plugin struct{}
type service struct {
	plugin.Services
	client *remote.Client
}

type model struct {
	ID        int64          `json:"id"`
	Name      string         `json:"name"`
	Type      string         `json:"type"`
	NSFW      bool           `json:"nsfw"`
	Tags      []string       `json:"tags"`
	Versions  []modelVersion `json:"modelVersions"`
	Source    string         `json:"source,omitempty"`
	Imported  bool           `json:"imported"`
	Installed *bool          `json:"installed,omitempty"`
}

type modelVersion struct {
	ID          int64       `json:"id"`
	Name        string      `json:"name"`
	BaseModel   string      `json:"baseModel"`
	PublishedAt string      `json:"publishedAt,omitempty"`
	Files       []modelFile `json:"files,omitempty"`
	Imported    bool        `json:"imported"`
}

type modelFile struct {
	ID     int64   `json:"id"`
	Name   string  `json:"name"`
	Type   string  `json:"type"`
	SizeKB float64 `json:"sizeKB"`
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		URL   string `yaml:"url"`
		Token string `yaml:"api-token-env"`
	}
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	key, err := plugin.Env("api-token-env", cfg.Token)
	if err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.URL, key, 20*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	s := &service{deps, client}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{
		Migrations: migrations,
		Events:     []string{"imported", "bookmark.changed", "model.linked"},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: s.models}, {Method: "GET", Path: "/models/{id}", Handler: s.detail},
			{Method: "GET", Path: "/media", Handler: s.browse},
			{Method: "GET", Path: "/media/{id}", Handler: s.mediaDetail},
			{Method: "POST", Path: "/models/{id}/import", Handler: s.importReference},
			{Method: "POST", Path: "/models/{id}/link", Handler: s.link},
			{Method: "GET", Path: "/model-versions/{id}", Handler: s.versionDetail},
			{Method: "POST", Path: "/model-versions/{id}/import", Handler: s.importVersion},
			{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
			{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
			{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
		},
	}, nil
}

func listing(r *http.Request) url.Values {
	page := 1
	if v, err := strconv.Atoi(r.URL.Query().Get("page")); err == nil && v > 0 && v <= 1000 {
		page = v
	}
	values := url.Values{"limit": {"30"}, "page": {strconv.Itoa(page)}}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" && len(cursor) <= 512 {
		values.Set("cursor", cursor)
		values.Del("page")
	}
	if sort := r.URL.Query().Get("sort"); sort != "" && len(sort) <= 80 {
		values.Set("sort", sort)
	}
	if period := r.URL.Query().Get("period"); period != "" && len(period) <= 40 {
		values.Set("period", period)
	}
	if base := r.URL.Query().Get("baseModel"); base != "" && len(base) <= 80 {
		values.Set("baseModels", base)
	}
	if username := r.URL.Query().Get("username"); username != "" && len(username) <= 80 {
		values.Set("username", username)
	}
	return values
}

func (s *service) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := listing(r)
	q := r.URL.Query().Get("q")
	if len(q) > 200 {
		plugin.Problem(w, 400, "Search is too long")
		return
	}
	if q != "" {
		query.Set("query", q)
	}
	switch r.URL.Query().Get("kind") {
	case "model":
		query.Set("types", "Checkpoint")
	case "lora":
		query.Set("types", "LORA")
	case "":
	default:
		plugin.Problem(w, 400, "Choose a model or LoRA")
		return
	}
	allow := a.Access.Features["uncensoredModels"]
	if !allow {
		query.Set("nsfw", "false")
	}
	var list struct {
		Items    []model
		Metadata struct{ NextPage, NextCursor string }
	}
	if err := s.client.JSON(r.Context(), "GET", "/models?"+query.Encode(), nil, &list); err != nil {
		plugin.Problem(w, 502, "Could not search Civitai")
		return
	}
	items := []model{}
	for _, m := range list.Items {
		if !m.NSFW || allow {
			items = append(items, m)
		}
	}
	if err := s.annotate(r.Context(), a, items); err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items, "hasNext": list.Metadata.NextPage != "" || list.Metadata.NextCursor != "",
		"nextCursor": list.Metadata.NextCursor})
}

func (s *service) load(w http.ResponseWriter, r *http.Request, a store.Account) (model, bool) {
	var m model
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Choose a Civitai model ID")
		return m, false
	}
	if err := s.client.JSON(r.Context(), "GET", "/models/"+strconv.FormatInt(id, 10), nil, &m); err != nil {
		if upstream, ok := err.(*remote.Error); ok && upstream.Status == 404 {
			plugin.Problem(w, 404, "Civitai model not found")
		} else {
			plugin.Problem(w, 502, "Could not load the Civitai model")
		}
		return m, false
	}
	if m.ID != id || (m.NSFW && !a.Access.Features["uncensoredModels"]) {
		plugin.Problem(w, 404, "Civitai model not found")
		return m, false
	}
	return m, true
}

func (s *service) detail(w http.ResponseWriter, r *http.Request, a store.Account) {
	if m, ok := s.load(w, r, a); ok {
		items := []model{m}
		if err := s.annotate(r.Context(), a, items); err != nil {
			plugin.Internal(w, err)
			return
		}
		plugin.JSON(w, 200, items[0])
	}
}
func (s *service) importReference(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		plugin.Problem(w, 403, "Administrator access required")
		return
	}
	if !s.Enabled("library") {
		plugin.Problem(w, 409, "Enable the Library plugin to import references")
		return
	}
	m, ok := s.load(w, r, a)
	if !ok {
		return
	}
	result, err := s.saveReference(r.Context(), m, 0)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.publishImport(r.Context(), result.Kind, result.ID)
	plugin.JSON(w, 201, result)
}
