package civitai

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type Plugin struct{}
type service struct {
	plugin.Services
	client *remote.Client
}

type model struct {
	ID       int64    `json:"id"`
	Name     string   `json:"name"`
	Type     string   `json:"type"`
	NSFW     bool     `json:"nsfw"`
	Tags     []string `json:"tags"`
	Versions []struct {
		ID        int64  `json:"id"`
		Name      string `json:"name"`
		BaseModel string `json:"baseModel"`
	} `json:"modelVersions"`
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
	return plugin.Contribution{
		Events: []string{"imported"},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: s.models}, {Method: "GET", Path: "/models/{id}", Handler: s.detail},
			{Method: "GET", Path: "/media", Handler: s.browse}, {Method: "POST", Path: "/models/{id}/import", Handler: s.importReference},
		},
	}, nil
}

func listing(r *http.Request) url.Values {
	page := 1
	if v, err := strconv.Atoi(r.URL.Query().Get("page")); err == nil && v > 0 && v <= 1000 {
		page = v
	}
	return url.Values{"limit": {"30"}, "page": {strconv.Itoa(page)}}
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
		Metadata struct{ NextPage string }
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
	plugin.JSON(w, 200, map[string]any{"items": items, "hasNext": list.Metadata.NextPage != ""})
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
		plugin.JSON(w, 200, m)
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
	kind := "profiles"
	if strings.EqualFold(m.Type, "lora") || strings.EqualFold(m.Type, "locon") {
		kind = "loras"
	}
	source := fmt.Sprintf("https://civitai.com/models/%d", m.ID)
	data, err := json.Marshal(map[string]any{"source": source, "civitai": m})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	ref := library.Entry{Kind: kind, ID: fmt.Sprintf("civitai:%d", m.ID), Name: m.Name, Uncensored: m.NSFW, Data: data}
	if err := library.Import(r.Context(), s.Store, []library.Entry{ref}); err != nil {
		plugin.Internal(w, err)
		return
	}
	if ids, err := s.Store.AccessRecipients(r.Context(), 0, "*"); err == nil {
		for _, id := range ids {
			s.Publish(id, "imported", map[string]string{"kind": kind, "id": ref.ID})
		}
	}
	plugin.JSON(w, 201, map[string]string{"kind": kind, "id": ref.ID, "source": source})
}

type item struct {
	ID        int64           `json:"id"`
	URL       string          `json:"url"`
	Width     int             `json:"width"`
	Height    int             `json:"height"`
	NSFWLevel string          `json:"nsfwLevel"`
	Username  string          `json:"username"`
	Meta      json.RawMessage `json:"meta"`
}

func (s *service) browse(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := listing(r)
	if value := r.URL.Query().Get("modelId"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Choose a Civitai model ID")
			return
		}
		query.Set("modelId", strconv.FormatInt(id, 10))
	}
	allow := a.Access.Features["uncensoredModels"]
	if !allow {
		query.Set("nsfw", "None")
	}
	var list struct {
		Items    []json.RawMessage
		Metadata struct{ NextPage string }
	}
	if err := s.client.JSON(r.Context(), "GET", "/images?"+query.Encode(), nil, &list); err != nil {
		plugin.Problem(w, 502, "Could not load Civitai media")
		return
	}
	data := []item{}
	for _, raw := range list.Items {
		var media item
		if json.Unmarshal(raw, &media) != nil {
			// Older deployments represent nsfwLevel as an integer.
			var numeric struct {
				ID                       int64
				URL                      string
				Width, Height, NSFWLevel int
				Username                 string
				Meta                     json.RawMessage
			}
			if json.Unmarshal(raw, &numeric) != nil {
				continue
			}
			media = item{numeric.ID, numeric.URL, numeric.Width, numeric.Height, strconv.Itoa(numeric.NSFWLevel), numeric.Username, numeric.Meta}
		}
		if media.ID == 0 || !strings.HasPrefix(media.URL, "https://") {
			continue
		}
		if !allow && media.NSFWLevel != "None" && media.NSFWLevel != "1" {
			continue
		}
		data = append(data, media)
	}
	plugin.JSON(w, 200, map[string]any{"items": data, "hasNext": list.Metadata.NextPage != ""})
}
