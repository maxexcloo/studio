package civitai

import (
	"context"
	"crypto/cipher"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var contents embed.FS

type Plugin struct{}

func (Plugin) Description() string { return "Browses Civitai and imports models and media." }

type service struct {
	plugin.Services
	// hiding keeps what each account hid from its listings.
	hiding plugin.Hides
	client *remote.Client
	// key is Studio's own Civitai key, empty when it has none.
	key      string
	cache    *answers
	checking atomic.Bool
	// syncing holds the accounts whose lists are syncing with Civitai now.
	syncing sync.Map
	// mediaBases is the base models the media listing takes, once it has refused one.
	mediaBases atomic.Pointer[[]string]
	// download fetches media originals, from public addresses only.
	download   *http.Client
	wgMu       sync.Mutex
	stopping   bool
	wg         sync.WaitGroup
	sealerMu   sync.Mutex
	sealerAEAD cipher.AEAD
}

func (s *service) goTask(fn func()) {
	s.wgMu.Lock()
	defer s.wgMu.Unlock()
	if !s.stopping {
		s.wg.Go(fn)
	}
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.wgMu.Lock()
	s.stopping = true
	s.wgMu.Unlock()
	s.wg.Wait()
}

type model struct {
	ID          int64       `json:"id"`
	Name        string      `json:"name"`
	Description string      `json:"description,omitempty"`
	Type        string      `json:"type"`
	NSFW        bool        `json:"nsfw"`
	Tags        []string    `json:"tags"`
	Creator     *creator    `json:"creator,omitempty"`
	Stats       *modelStats `json:"stats,omitempty"`
	// Licence terms, as Civitai names them.
	AllowNoCredit         *bool           `json:"allowNoCredit,omitempty"`
	AllowCommercialUse    json.RawMessage `json:"allowCommercialUse,omitempty"`
	AllowDerivatives      *bool           `json:"allowDerivatives,omitempty"`
	AllowDifferentLicense *bool           `json:"allowDifferentLicense,omitempty"`
	// Licence is the terms above that limit the model's use, in words; empty when none do.
	Licence  string         `json:"licence,omitempty"`
	Versions []modelVersion `json:"modelVersions"`
	Source   string         `json:"source,omitempty"`
	Imported bool           `json:"imported"`
}

type creator struct {
	Username string `json:"username"`
	Image    string `json:"image,omitempty"`
}

type modelStats struct {
	Downloads int64 `json:"downloadCount"`
	Likes     int64 `json:"thumbsUpCount"`
}

type modelVersion struct {
	ID           int64          `json:"id"`
	Name         string         `json:"name"`
	BaseModel    string         `json:"baseModel"`
	PublishedAt  string         `json:"publishedAt,omitempty"`
	TrainedWords []string       `json:"trainedWords,omitempty"`
	Files        []modelFile    `json:"files,omitempty"`
	Images       []versionImage `json:"images,omitempty"`
	Imported     bool           `json:"imported"`
	// LibraryID is the Library record of an imported LoRA version.
	LibraryID string `json:"libraryId,omitempty"`
	// Availability and the end of early access are Civitai's own; EarlyAccess says the version
	// can't be downloaded freely yet.
	Availability        string `json:"availability,omitempty"`
	EarlyAccessEndsAt   string `json:"earlyAccessEndsAt,omitempty"`
	EarlyAccessDeadline string `json:"earlyAccessDeadline,omitempty"`
	EarlyAccess         bool   `json:"earlyAccess,omitempty"`
}

// early reports whether Civitai holds a version in early access, which only its supporters may
// download: it says so, or names an end still to come.
func early(v modelVersion) bool {
	if v.Availability == "EarlyAccess" {
		return true
	}
	for _, ends := range []string{v.EarlyAccessEndsAt, v.EarlyAccessDeadline} {
		if at, err := time.Parse(time.RFC3339, ends); err == nil && at.After(time.Now()) {
			return true
		}
	}
	return false
}

type versionImage struct {
	// ID is the image's own page on Civitai, 0 when its address doesn't say.
	ID        int64           `json:"id"`
	URL       string          `json:"url"`
	Thumbnail string          `json:"thumbnail"`
	Type      string          `json:"type,omitempty"`
	NSFWLevel json.RawMessage `json:"nsfwLevel,omitempty"`
	Width     int             `json:"width"`
	Height    int             `json:"height"`
	// HasPrompt says the image lists the prompt that made it.
	HasPrompt bool `json:"hasPositivePrompt"`
}

type modelFile struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	Type        string  `json:"type"`
	SizeKB      float64 `json:"sizeKB"`
	Primary     bool    `json:"primary,omitempty"`
	DownloadURL string  `json:"downloadUrl,omitempty"`
	// PickleScan and VirusScan are Civitai's scans, "Success" once each passed and "Danger" when
	// one found something.
	PickleScan string `json:"pickleScanResult,omitempty"`
	VirusScan  string `json:"virusScanResult,omitempty"`
	// Install marks the file Install downloads.
	Install  bool `json:"install,omitempty"`
	Metadata struct {
		Format string `json:"format,omitempty"`
	} `json:"metadata"`
	Hashes struct {
		SHA256 string `json:"SHA256,omitempty"`
	} `json:"hashes"`
}

type settings struct {
	URL          string `yaml:"url" hint:"-" doc:"The Civitai API Studio browses and imports from." default:"https://civitai.com/api/v1" app:"true"`
	KeyEnv       string `yaml:"api-key-env" doc:"The environment variable holding a Civitai API key." example:"STUDIO_CIVITAI_API_KEY"`
	UpdateChecks bool   `yaml:"update-checks" doc:"Checks Library LoRAs for new versions daily." default:"true" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if _, err := remote.New(cfg.URL, "", 20*time.Second); err != nil {
		return plugin.Contribution{}, fmt.Errorf("url: %w", err)
	}
	key, err := plugin.Env("api-key-env", cfg.KeyEnv)
	if err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.URL, key, 20*time.Second)
	if err != nil {
		return plugin.Contribution{}, fmt.Errorf("url: %w", err)
	}
	s := &service{Services: deps, client: client, key: key, cache: &answers{entries: map[string]answer{}}, download: remote.PublicMediaClient()}
	tasks := []func(context.Context){s.syncHourly, s.shutdown}
	if cfg.UpdateChecks {
		tasks = append(tasks, s.checkDaily)
	}
	s.hiding = plugin.Hides{Services: deps, Source: "civitai", Table: "civitai_hides", Kinds: []string{"media", "model", "creator"}}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{
		Migrations: migrations,
		Events:     []string{"bookmark.changed", "follows.changed", "hides.changed", "pages.changed", "sync.changed", "updates.checked"},
		Tasks:      tasks,
		Tools:      s.tools(),
		Installs:   &plugin.Installs{Civitai: s.installLink},
		Connections: []plugin.Connection{{Name: "Civitai", URL: cfg.URL, Uses: "Models, Pictures & Imports", Key: cfg.KeyEnv,
			Settings: []string{"plugins.civitai.url"},
			Health:   func(ctx context.Context) error { return client.JSON(ctx, "GET", "/enums", nil, nil) }}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: s.models}, {Method: "GET", Path: "/models/{id}", Handler: s.detail},
			{Method: "GET", Path: "/media", Handler: s.browse},
			{Method: "POST", Path: "/media/{id}/import", Handler: s.importMedia},
			{Method: "GET", Path: "/media/{id}/metadata", Handler: s.metadata},
			{Method: "GET", Path: "/thumb", Handler: s.thumb},
			{Method: "GET", Path: "/enums", Handler: s.enums},
			{Method: "GET", Path: "/resources", Handler: s.resources},
			{Method: "GET", Path: "/comments", Handler: s.comments},
			{Method: "POST", Path: "/model-versions/{id}/install", Handler: s.install},
			{Method: "POST", Path: "/updates/check", Handler: s.checkNow},
			{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
			{Method: "POST", Path: "/bookmarks", Handler: s.changeBookmarks},
			{Method: "POST", Path: "/lists", Handler: s.saveList},
			{Method: "PUT", Path: "/lists/{id}", Handler: s.saveList},
			{Method: "DELETE", Path: "/lists/{id}", Handler: s.deleteList},
			{Method: "GET", Path: "/sync", Handler: s.sync}, {Method: "PUT", Path: "/sync", Handler: s.connect},
			{Method: "POST", Path: "/sync", Handler: s.syncNow}, {Method: "DELETE", Path: "/sync", Handler: s.disconnect},
			{Method: "GET", Path: "/pages", Handler: s.listPages},
			{Method: "PUT", Path: "/pages/{id}", Handler: s.savePage},
			{Method: "DELETE", Path: "/pages/{id}", Handler: s.deletePage},
			{Method: "GET", Path: "/creators/{username}", Handler: s.creator},
			{Method: "GET", Path: "/follows", Handler: s.listFollows},
			{Method: "PUT", Path: "/follows/{username}", Handler: s.follow},
			{Method: "DELETE", Path: "/follows/{username}", Handler: s.unfollow},
			{Method: "GET", Path: "/hides", Handler: s.hiding.ListHandler},
			{Method: "PUT", Path: "/hides/{kind}/{key}", Handler: s.changeHide},
			{Method: "DELETE", Path: "/hides/{kind}/{key}", Handler: s.changeHide},
		},
	}, nil
}

// modelTypes are Civitai's names for the kinds of model Studio browses.
var modelTypes = map[string]string{"model": "Checkpoint", "lora": "LORA", "locon": "LoCon", "dora": "DoRA",
	"embedding": "TextualInversion", "controlnet": "Controlnet", "upscaler": "Upscaler", "vae": "VAE", "workflow": "Workflows"}

// Civitai's rating levels: PG 1, PG-13 2, R 4, X 8 and XXX 16. Accounts without uncensored
// access see PG and PG-13 only.
const safeLevels = 1 | 2

// ratingLevels reads the requested rating levels, limited to what the account may see.
func ratingLevels(raw string, a store.Account) (int, bool) {
	allowed := 31
	if !a.Access.Features["uncensoredModels"] {
		allowed = safeLevels
	}
	if raw == "" {
		return allowed, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 31 || n&allowed == 0 {
		return 0, false
	}
	return n & allowed, true
}

// listing reads the filters, sort and page models and media share, asking for limit items a page
// or fewer where the request asks for fewer.
func listing(r *http.Request, limit int) url.Values {
	q := r.URL.Query()
	if fewer, err := strconv.Atoi(q.Get("limit")); err == nil && fewer > 0 && fewer < limit {
		limit = fewer
	}
	page := 1
	if v, err := strconv.Atoi(q.Get("page")); err == nil && v > 0 && v <= 1000 {
		page = v
	}
	values := url.Values{"limit": {strconv.Itoa(limit)}, "page": {strconv.Itoa(page)}}
	if cursor := q.Get("cursor"); cursor != "" && len(cursor) <= 512 {
		values.Set("cursor", cursor)
		values.Del("page")
	}
	for _, name := range []string{"sort", "period", "username", "tag"} {
		if value := q.Get(name); value != "" {
			values.Set(name, value)
		}
	}
	for _, base := range q["baseModel"] {
		values.Add("baseModels", base)
	}
	return values
}

const (
	maxIDs   = 200
	idsBatch = 50
)

// parseIDs parses comma-separated and/or repeated positive Civitai IDs, deduplicated.
func parseIDs(raw []string) ([]string, bool) {
	seen := map[int64]bool{}
	var ids []string
	for _, entry := range raw {
		for part := range strings.SplitSeq(entry, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			n, err := strconv.ParseInt(part, 10, 64)
			if err != nil || n <= 0 {
				return nil, false
			}
			if !seen[n] {
				seen[n] = true
				ids = append(ids, strconv.FormatInt(n, 10))
				if len(ids) > maxIDs {
					return nil, false
				}
			}
		}
	}
	return ids, true
}

func (s *service) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	levels, ok := ratingLevels(r.URL.Query().Get("rating"), a)
	if !ok {
		plugin.Problem(w, 400, "Choose rating levels your account can see")
		return
	}
	// Civitai filters models by a mature switch only, where true includes mature models beside
	// the rest; finer levels apply to their media and version images.
	allow := levels&^safeLevels != 0
	// Levels chosen that are all mature leave the rest out, so R alone lists only mature models.
	mature := levels&safeLevels == 0
	rated := func(m model) bool { return m.NSFW && allow || !m.NSFW && !mature }
	var types []string
	for _, kind := range r.URL.Query()["kind"] {
		if modelTypes[kind] == "" {
			plugin.Problem(w, 400, "Choose a kind of Civitai model")
			return
		}
		types = append(types, modelTypes[kind])
	}
	var items []model
	var hasNext bool
	var nextCursor string
	if rawIDs := r.URL.Query()["ids"]; len(rawIDs) > 0 {
		ids, valid := parseIDs(rawIDs)
		if !valid {
			plugin.Problem(w, 400, "Choose valid Civitai model IDs")
			return
		}
		// The kinds and base models asked for narrow them, as for what is installed heading a listing.
		filters := url.Values{"nsfw": {strconv.FormatBool(allow)}}
		if len(types) > 0 {
			filters["types"] = types
		}
		if bases := r.URL.Query()["baseModel"]; len(bases) > 0 {
			filters["baseModels"] = bases
		}
		records, err := s.getByIDs(r.Context(), "/models", filters, ids)
		if err != nil {
			failed(w, err, "Could not load the Civitai models")
			return
		}
		items = []model{}
		for _, record := range records {
			var m model
			if json.Unmarshal(record, &m) == nil && rated(m) {
				items = append(items, m)
			}
		}
	} else {
		query := listing(r, 40)
		if q := r.URL.Query().Get("q"); q != "" {
			// Civitai pages a search by cursor only.
			query.Set("query", q)
			query.Del("page")
		}
		if len(types) > 0 {
			query["types"] = types
		}
		query.Set("nsfw", strconv.FormatBool(allow))
		var list struct {
			Items    []model
			Metadata struct{ NextPage, NextCursor string }
		}
		if err := s.get(r.Context(), "/models?"+query.Encode(), &list); err != nil && !notFound(err) {
			failed(w, err, "Could not search Civitai")
			return
		}
		items = []model{}
		for _, m := range list.Items {
			if rated(m) {
				items = append(items, m)
			}
		}
		hasNext = list.Metadata.NextPage != "" || list.Metadata.NextCursor != ""
		nextCursor = list.Metadata.NextCursor
	}
	if err := s.annotate(r.Context(), a, items, levels); err != nil {
		plugin.Internal(w, err)
		return
	}
	covers := []string{}
	for i := range items {
		items[i] = listed(items[i])
		for _, version := range items[i].Versions {
			for _, cover := range version.Images {
				if strings.HasPrefix(cover.URL, imageHost) {
					covers = append(covers, cover.URL)
				}
			}
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, covers, s.fetchRendition)
	plugin.JSON(w, 200, map[string]any{"items": items, "hasNext": hasNext, "nextCursor": nextCursor})
}

// listed keeps what a listing tile shows: the latest version's base model and first image. The
// model page loads the rest, which runs to megabytes a page.
func listed(m model) model {
	tile := model{ID: m.ID, Name: m.Name, Type: m.Type, NSFW: m.NSFW, Creator: m.Creator, Stats: m.Stats,
		Source: m.Source, Imported: m.Imported, Versions: []modelVersion{}}
	if len(m.Versions) > 0 {
		v := m.Versions[0]
		tile.Versions = []modelVersion{{ID: v.ID, Name: v.Name, BaseModel: v.BaseModel, EarlyAccess: v.EarlyAccess, Imported: v.Imported, LibraryID: v.LibraryID, Images: v.Images[:min(len(v.Images), 1)]}}
	}
	return tile
}

func (s *service) load(w http.ResponseWriter, r *http.Request, a store.Account) (model, bool) {
	var m model
	id, ok := plugin.PathID(w, r, "id", "Civitai model")
	if !ok {
		return m, false
	}
	if err := s.get(r.Context(), "/models/"+strconv.FormatInt(id, 10), &m); err != nil {
		if notFound(err) {
			plugin.Problem(w, 404, "Civitai model not found")
		} else {
			failed(w, err, "Could not load the Civitai model")
		}
		return m, false
	}
	if m.ID != id || (m.NSFW && !a.Access.Features["uncensoredModels"]) {
		plugin.Problem(w, 404, "Civitai model not found")
		return m, false
	}
	return m, true
}

// failed reports an upstream failure, telling the account when Civitai is limiting requests or
// refused the API key.
func failed(w http.ResponseWriter, err error, message string) {
	if errors.Is(err, errBusy) {
		plugin.Problem(w, 503, err.Error())
		return
	}
	if upstream, ok := errors.AsType[*remote.Error](err); ok && (upstream.Status == 401 || upstream.Status == 403) {
		plugin.Problem(w, 502, "Civitai refused the request; check the Civitai API key")
		return
	}
	plugin.Problem(w, 502, message)
}

// notFound is Civitai's 404, which for a listing's creator means nothing matches.
func notFound(err error) bool {
	upstream, ok := errors.AsType[*remote.Error](err)
	return ok && upstream.Status == 404
}

// enums lists Civitai's base models for the browse filters.
func (s *service) enums(w http.ResponseWriter, r *http.Request, _ store.Account) {
	var reply struct {
		Active []string `json:"ActiveBaseModel"`
		All    []string `json:"BaseModel"`
	}
	if err := s.get(r.Context(), "/enums", &reply); err != nil {
		failed(w, err, "Could not load Civitai's base models")
		return
	}
	bases := reply.Active
	if len(bases) == 0 {
		bases = reply.All
	}
	if bases == nil {
		bases = []string{}
	}
	plugin.JSON(w, 200, map[string][]string{"baseModels": bases})
}

func (s *service) detail(w http.ResponseWriter, r *http.Request, a store.Account) {
	if m, ok := s.load(w, r, a); ok {
		m.Description = markdown(m.Description)
		items := []model{m}
		levels, _ := ratingLevels("", a)
		if err := s.annotate(r.Context(), a, items, levels); err != nil {
			plugin.Internal(w, err)
			return
		}
		items[0].Licence = licence(m)
		plugin.JSON(w, 200, items[0])
	}
}
