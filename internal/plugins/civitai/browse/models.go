package browse

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type Model struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Type        string `json:"type"`
	NSFW        bool   `json:"nsfw"`
	// PublishedAt is when a listed model's latest version came out, which Newest and Oldest go by.
	PublishedAt string      `json:"publishedAt,omitempty"`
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
	Versions []ModelVersion `json:"modelVersions"`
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

type ModelVersion struct {
	ID           int64          `json:"id"`
	Name         string         `json:"name"`
	BaseModel    string         `json:"baseModel"`
	PublishedAt  string         `json:"publishedAt,omitempty"`
	TrainedWords []string       `json:"trainedWords,omitempty"`
	Files        []ModelFile    `json:"files,omitempty"`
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

// Early reports whether Civitai holds a version in early access, which only its supporters may
// download: it says so, or names an end still to come.
func Early(v ModelVersion) bool {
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

type ModelFile struct {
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

// modelTypes are Civitai's names for the kinds of model Studio browses.
var modelTypes = map[string]string{"model": "Checkpoint", "lora": "LORA", "locon": "LoCon", "dora": "DoRA",
	"embedding": "TextualInversion", "controlnet": "Controlnet", "upscaler": "Upscaler", "vae": "VAE", "workflow": "Workflows"}

// Filters are the filters, sort and page models and media share.
type Filters struct {
	IDs        []string `json:"-" query:"ids"`
	BaseModels []string `json:"-" query:"baseModel"`
	Rating     string   `json:"-" query:"rating"`
	Limit      string   `json:"-" query:"limit"`
	Page       string   `json:"-" query:"page"`
	Cursor     string   `json:"-" query:"cursor"`
	Sort       string   `json:"-" query:"sort"`
	Period     string   `json:"-" query:"period"`
	Username   string   `json:"-" query:"username"`
	Tag        string   `json:"-" query:"tag"`
}

// listing asks Civitai for limit items a page, or fewer where the filters ask for fewer.
func (f Filters) listing(limit int) url.Values {
	if fewer, err := strconv.Atoi(f.Limit); err == nil && fewer > 0 && fewer < limit {
		limit = fewer
	}
	page := 1
	if v, err := strconv.Atoi(f.Page); err == nil && v > 0 && v <= 1000 {
		page = v
	}
	values := url.Values{"limit": {strconv.Itoa(limit)}, "page": {strconv.Itoa(page)}}
	if f.Cursor != "" && len(f.Cursor) <= 512 {
		values.Set("cursor", f.Cursor)
		values.Del("page")
	}
	for name, value := range map[string]string{"sort": f.Sort, "period": f.Period, "username": f.Username, "tag": f.Tag} {
		if value != "" {
			values.Set(name, value)
		}
	}
	for _, base := range f.BaseModels {
		values.Add("baseModels", base)
	}
	return values
}

const (
	MaxIDs = 200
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
				if len(ids) > MaxIDs {
					return nil, false
				}
			}
		}
	}
	return ids, true
}

type ModelFilters struct {
	Filters
	Kinds []string `json:"-" query:"kind"`
	Query string   `json:"-" query:"q"`
}

type modelPage struct {
	Items   []Model `json:"items"`
	HasNext bool    `json:"hasNext"`
	Next    string  `json:"nextCursor"`
}

func (s *Service) Models(ctx context.Context, a accounts.Account, in ModelFilters) (modelPage, error) {
	levels, ok := site.RatingLevels(in.Rating, a)
	if !ok {
		return modelPage{}, plugin.ToolError{Message: "Choose rating levels your account can see"}
	}
	// Civitai filters models by a mature switch only, where true includes mature models beside
	// the rest; finer levels apply to their media and version images.
	allow := levels&^site.SafeLevels != 0
	// Levels chosen that are all mature leave the rest out, so R alone lists only mature models.
	mature := levels&site.SafeLevels == 0
	rated := func(m Model) bool { return m.NSFW && allow || !m.NSFW && !mature }
	var types []string
	for _, kind := range in.Kinds {
		if modelTypes[kind] == "" {
			return modelPage{}, plugin.ToolError{Message: "Choose a kind of Civitai model"}
		}
		types = append(types, modelTypes[kind])
	}
	out := modelPage{Items: []Model{}}
	if len(in.IDs) > 0 {
		ids, valid := parseIDs(in.IDs)
		if !valid {
			return modelPage{}, plugin.ToolError{Message: "Choose valid Civitai model IDs"}
		}
		// The kinds and base models asked for narrow them, as for what is installed heading a listing.
		filters := url.Values{"nsfw": {strconv.FormatBool(allow)}}
		if len(types) > 0 {
			filters["types"] = types
		}
		if len(in.BaseModels) > 0 {
			filters["baseModels"] = in.BaseModels
		}
		records, err := s.site.GetByIDs(ctx, "/models", filters, ids)
		if err != nil {
			return modelPage{}, site.Failed(err, "Could not load the Civitai models")
		}
		for _, record := range records {
			var m Model
			if json.Unmarshal(record, &m) == nil && rated(m) {
				out.Items = append(out.Items, m)
			}
		}
	} else {
		query := in.listing(40)
		if in.Query != "" {
			// Civitai pages a search by cursor only.
			query.Set("query", in.Query)
			query.Del("page")
		}
		if len(types) > 0 {
			query["types"] = types
		}
		query.Set("nsfw", strconv.FormatBool(allow))
		var list struct {
			Items    []Model
			Metadata struct{ NextPage, NextCursor string }
		}
		if err := s.site.Get(ctx, "/models?"+query.Encode(), &list); err != nil && !site.NotFound(err) {
			return modelPage{}, site.Failed(err, "Could not search Civitai")
		}
		for _, m := range list.Items {
			if rated(m) {
				out.Items = append(out.Items, m)
			}
		}
		out.HasNext = list.Metadata.NextPage != "" || list.Metadata.NextCursor != ""
		out.Next = list.Metadata.NextCursor
	}
	if err := s.annotate(ctx, a, out.Items, levels); err != nil {
		return modelPage{}, err
	}
	covers := []string{}
	for i := range out.Items {
		out.Items[i] = listed(out.Items[i])
		for _, version := range out.Items[i].Versions {
			for _, cover := range version.Images {
				if strings.HasPrefix(cover.URL, site.ImageHost) {
					covers = append(covers, cover.URL)
				}
			}
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, covers, s.site.FetchRendition)
	return out, nil
}

// listed keeps what a listing tile shows: the latest version's base model and first image. The
// model page loads the rest, which runs to megabytes a page.
func listed(m Model) Model {
	tile := Model{ID: m.ID, Name: m.Name, Type: m.Type, NSFW: m.NSFW, Creator: m.Creator, Stats: m.Stats,
		Source: m.Source, Imported: m.Imported, Versions: []ModelVersion{}}
	for _, v := range m.Versions {
		// Civitai's times share one format, so they compare as text.
		tile.PublishedAt = max(tile.PublishedAt, v.PublishedAt)
	}
	if len(m.Versions) > 0 {
		v := m.Versions[0]
		tile.Versions = []ModelVersion{{ID: v.ID, Name: v.Name, BaseModel: v.BaseModel, EarlyAccess: v.EarlyAccess, Imported: v.Imported, LibraryID: v.LibraryID, Images: v.Images[:min(len(v.Images), 1)]}}
	}
	return tile
}

func (s *Service) load(ctx context.Context, a accounts.Account, id int64) (Model, error) {
	var m Model
	if err := CheckID(id, "Civitai model"); err != nil {
		return m, err
	}
	if err := s.site.Get(ctx, "/models/"+strconv.FormatInt(id, 10), &m); err != nil {
		return m, site.Unread(err, "Civitai model not found", "Could not load the Civitai model")
	}
	if m.ID != id || (m.NSFW && !a.Access.Features["uncensoredModels"]) {
		return m, plugin.Refuse(404, "Civitai model not found")
	}
	return m, nil
}

// CheckID refuses an ID a tool was given that a route's path wouldn't take.
func CheckID(id int64, label string) error {
	if id < 1 {
		return plugin.ToolError{Message: "Invalid " + label + " ID"}
	}
	return nil
}

type baseModels struct {
	BaseModels []string `json:"baseModels"`
}

// Enums lists Civitai's base models for the browse filters.
func (s *Service) Enums(ctx context.Context, _ accounts.Account, _ plugin.None) (baseModels, error) {
	var reply struct {
		Active []string `json:"ActiveBaseModel"`
		All    []string `json:"BaseModel"`
	}
	if err := s.site.Get(ctx, "/enums", &reply); err != nil {
		return baseModels{}, site.Failed(err, "Could not load Civitai's base models")
	}
	bases := reply.Active
	if len(bases) == 0 {
		bases = reply.All
	}
	if bases == nil {
		bases = []string{}
	}
	return baseModels{bases}, nil
}

type ModelRef struct {
	ID int64 `json:"-" path:"id" label:"Civitai model"`
}

func (s *Service) Detail(ctx context.Context, a accounts.Account, in ModelRef) (Model, error) {
	m, err := s.load(ctx, a, in.ID)
	if err != nil {
		return Model{}, err
	}
	m.Description = markdown(m.Description)
	items := []Model{m}
	levels, _ := site.RatingLevels("", a)
	if err := s.annotate(ctx, a, items, levels); err != nil {
		return Model{}, err
	}
	items[0].Licence = Licence(m)
	return items[0], nil
}
