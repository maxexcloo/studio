package browse

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type Item struct {
	ID        int64  `json:"id"`
	URL       string `json:"url"`
	Thumbnail string `json:"thumbnail"`
	Kind      string `json:"kind"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	NSFWLevel string `json:"nsfwLevel"`
	Username  string `json:"username"`
	// Generation is how it was made, nil when its post doesn't say.
	Generation *madewith.Generation `json:"generation,omitempty"`
	CreatedAt  string               `json:"createdAt,omitempty"`
	Source     string               `json:"source"`
	Tags       []mediaTag           `json:"tags,omitempty"`
	BaseModel  string               `json:"baseModel,omitempty"`
	Stats      *mediaStats          `json:"stats,omitempty"`
	// Duration is a video's length in seconds, where its post says how it was made.
	Duration float64 `json:"duration,omitempty"`
	// MediaID is the account's own copy, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
	// PostID is the post it belongs to, whose items import as one run.
	PostID int64 `json:"postId,omitempty"`
}

// mediaStats counts an image or video's reactions on Civitai.
type mediaStats struct {
	Likes    int64 `json:"likeCount"`
	Hearts   int64 `json:"heartCount"`
	Laughs   int64 `json:"laughCount"`
	Cries    int64 `json:"cryCount"`
	Comments int64 `json:"commentCount"`
}

// mediaTag is one of Civitai's tags on an image or video, which its listings filter by ID.
type mediaTag struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type mediaPage struct {
	Items   []Item `json:"items"`
	HasNext bool   `json:"hasNext"`
	Next    string `json:"nextCursor"`
}

type MediaFilters struct {
	Filters
	Kind      string `json:"-" query:"kind"`
	ModelID   string `json:"-" query:"modelId"`
	VersionID string `json:"-" query:"versionId"`
	PostID    string `json:"-" query:"postId"`
	TagID     string `json:"-" query:"tagId"`
}

// Browse lists images or videos: those Civitai's filters match, or with ids those asked for.
func (s *Service) Browse(ctx context.Context, a accounts.Account, in MediaFilters) (mediaPage, error) {
	query := in.listing(100)
	levels, ok := site.RatingLevels(in.Rating, a)
	if !ok {
		return mediaPage{}, plugin.ToolError{Message: "Choose rating levels your account can see"}
	}
	for _, each := range []struct{ value, name, label string }{
		{in.ModelID, "modelId", "model"},
		{in.VersionID, "modelVersionId", "version"},
		{in.PostID, "postId", "post"},
		{in.TagID, "tags", "tag"},
	} {
		if each.value == "" {
			continue
		}
		id, err := strconv.ParseInt(each.value, 10, 64)
		if err != nil || id <= 0 {
			return mediaPage{}, plugin.ToolError{Message: "Choose a Civitai " + each.label + " ID"}
		}
		query.Set(each.name, strconv.FormatInt(id, 10))
	}
	if len(in.IDs) > 0 {
		ids, valid := parseIDs(in.IDs)
		if !valid {
			return mediaPage{}, plugin.ToolError{Message: "Choose valid Civitai media IDs"}
		}
		items, err := s.MediaByIDs(ctx, ids, levels)
		if err != nil {
			return mediaPage{}, site.Failed(err, "Could not load Civitai media")
		}
		return s.shownMedia(ctx, a, mediaPage{Items: items})
	}
	if in.Kind == "image" || in.Kind == "video" {
		query.Set("type", in.Kind)
	} else if in.Kind != "" {
		return mediaPage{}, plugin.ToolError{Message: "Choose images or videos"}
	}
	result, err := s.readMedia(ctx, query, levels)
	if err != nil && !site.NotFound(err) {
		return mediaPage{}, site.Failed(err, "Could not load Civitai media")
	}
	return s.shownMedia(ctx, a, result)
}

// shownMedia marks what the account has imported and makes the page's thumbnails ahead of its tiles.
func (s *Service) shownMedia(ctx context.Context, a accounts.Account, result mediaPage) (mediaPage, error) {
	keys := make([]string, len(result.Items))
	for i, media := range result.Items {
		keys[i] = IngestKey(a.ID, media.ID)
	}
	imported, err := s.Store.Items.IngestedMedia(ctx, a.ID, keys)
	if err != nil {
		return mediaPage{}, err
	}
	for i := range result.Items {
		result.Items[i].MediaID = imported[keys[i]]
	}
	sources := make([]string, 0, len(result.Items))
	for _, media := range result.Items {
		if strings.HasPrefix(media.URL, site.ImageHost) {
			sources = append(sources, media.URL)
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, sources, s.site.FetchRendition)
	return result, nil
}

type MediaRef struct {
	ID int64 `json:"-" path:"id" label:"Civitai media"`
}

// FindMedia reads one Civitai image or video, as the account may see it.
func (s *Service) FindMedia(ctx context.Context, a accounts.Account, id int64) (Item, error) {
	if err := CheckID(id, "Civitai media"); err != nil {
		return Item{}, err
	}
	query := url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}
	levels, _ := site.RatingLevels("", a)
	items, err := s.readMedia(ctx, query, levels)
	if err != nil {
		return Item{}, site.Unread(err, "Civitai media not found", "Could not load Civitai media")
	}
	for _, record := range items.Items {
		if record.ID == id {
			return record, nil
		}
	}
	return Item{}, plugin.Refuse(404, "Civitai media not found")
}

type MediaMetadata struct {
	Metadata *madewith.Generation `json:"metadata"`
}

// Metadata says how an image or video was made.
func (s *Service) Metadata(ctx context.Context, a accounts.Account, in MediaRef) (MediaMetadata, error) {
	record, err := s.FindMedia(ctx, a, in.ID)
	if err != nil {
		return MediaMetadata{}, err
	}
	made, _ := s.MadeWith(ctx, a, record)
	return MediaMetadata{made}, nil
}

// MadeWith is how an item was made: what its post says, what an image's own file (Automatic1111's or
// ComfyUI's) adds, and the names Civitai gives its models and LoRAs. It is nil when neither says, and
// false when one couldn't be read just now.
func (s *Service) MadeWith(ctx context.Context, a accounts.Account, record Item) (*madewith.Generation, bool) {
	var g madewith.Generation
	if record.Generation != nil {
		g = *record.Generation
	}
	whole := true
	if record.Kind == "image" {
		file, err := media.FetchAIMetadata(ctx, s.site.Download, record.URL)
		whole = err == nil
		if file != nil {
			g.AddFile(*file)
		}
	}
	if g.Empty() {
		return nil, whole
	}
	resources, answered := s.named(ctx, a, g.Resources)
	g.Resources = resources
	return &g, whole && answered
}

// MetadataRoute answers metadata, for the browser to keep for a day once all of it was read.
func (s *Service) MetadataRoute(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	id, ok := plugin.PathID(w, r, "id", "Civitai media")
	if !ok {
		return
	}
	record, err := s.FindMedia(r.Context(), a, id)
	if plugin.Respond(w, err, "") {
		made, whole := s.MadeWith(r.Context(), a, record)
		if whole {
			w.Header().Set("Cache-Control", "private, max-age=86400")
		}
		plugin.JSON(w, 200, MediaMetadata{made})
	}
}

// IngestKey names a Civitai item among what the account imported, so importing it again finds it.
func IngestKey(account, id int64) string { return fmt.Sprintf("civitai:%d:%d", account, id) }

// mediaQuery asks a media listing for the rating levels given, with each item's settings and tags.
func mediaQuery(query url.Values, levels int) url.Values {
	query.Set("browsingLevel", strconv.Itoa(levels))
	query.Set("withMeta", "true")
	query.Set("withTags", "true")
	return query
}

// MediaByIDs reads the images and videos with these IDs that are within the rating levels.
func (s *Service) MediaByIDs(ctx context.Context, ids []string, levels int) ([]Item, error) {
	records, err := s.site.GetByIDs(ctx, "/images", mediaQuery(url.Values{}, levels), ids)
	if err != nil {
		return nil, err
	}
	return s.readItems(records, "", levels), nil
}

func (s *Service) readMedia(ctx context.Context, query url.Values, levels int) (mediaPage, error) {
	var list struct {
		Items    []json.RawMessage
		Metadata struct {
			NextPage   string
			NextCursor json.RawMessage
		}
	}
	asked := query["baseModels"]
	if known := s.mediaBases.Load(); known != nil {
		query["baseModels"] = knownBases(asked, *known)
	}
	// Nothing is listed on base models the listing doesn't know.
	if len(asked) > 0 && len(query["baseModels"]) == 0 {
		return mediaPage{Items: []Item{}}, nil
	}
	err := s.site.Get(ctx, "/images?"+mediaQuery(query, levels).Encode(), &list)
	if known, refused := mediaBases(err); refused && len(knownBases(query["baseModels"], known)) < len(query["baseModels"]) {
		s.mediaBases.Store(&known)
		return s.readMedia(ctx, query, levels)
	}
	if err != nil {
		return mediaPage{Items: []Item{}}, err
	}
	// A model's images page by a number, the rest by text.
	cursor := madewith.Loose(list.Metadata.NextCursor)
	return mediaPage{Items: s.readItems(list.Items, query.Get("type"), levels),
		HasNext: list.Metadata.NextPage != "" || cursor != "", Next: cursor}, nil
}

// mediaBases reads the base models Civitai's media listing takes from its refusal of one it
// doesn't: the listing knows fewer than its enums and model listing do.
func mediaBases(err error) ([]string, bool) {
	upstream, ok := errors.AsType[*remote.Error](err)
	if !ok || upstream.Status != 400 {
		return nil, false
	}
	var issues []struct {
		Path   []any
		Values []string
	}
	if json.Unmarshal([]byte(upstream.Message), &issues) != nil {
		return nil, false
	}
	for _, issue := range issues {
		if len(issue.Path) > 0 && issue.Path[0] == "baseModels" && len(issue.Values) > 0 {
			return issue.Values, true
		}
	}
	return nil, false
}

// knownBases keeps the base models the media listing takes.
func knownBases(bases, known []string) []string {
	return slices.DeleteFunc(slices.Clone(bases), func(base string) bool { return !slices.Contains(known, base) })
}

// readItems reads a listing's records, leaving out those of another kind or outside the rating levels.
func (s *Service) readItems(records []json.RawMessage, only string, levels int) []Item {
	items := []Item{}
	for _, record := range records {
		var raw struct {
			ID            int64
			URL           string
			Type          string
			Width, Height int
			NSFWLevel     json.RawMessage
			BrowsingLevel json.RawMessage
			Username      string
			Meta          json.RawMessage
			CreatedAt     string
			Tags          []mediaTag
			BaseModel     string
			Stats         *mediaStats
			Versions      []int64 `json:"modelVersionIds"`
			PostID        int64
		}
		if json.Unmarshal(record, &raw) != nil {
			continue
		}
		kind := strings.ToLower(raw.Type)
		if kind == "" {
			kind = "image"
		}
		link, err := url.Parse(raw.URL)
		if raw.ID <= 0 || err != nil || link.Scheme != "https" || link.Host == "" || link.User != nil ||
			(kind != "image" && kind != "video") || (only != "" && only != kind) {
			continue
		}
		level := strings.Trim(string(raw.NSFWLevel), "\"")
		if len(raw.BrowsingLevel) != 0 && string(raw.BrowsingLevel) != "null" {
			level = strings.Trim(string(raw.BrowsingLevel), "\"")
		}
		if site.LevelBits(level)&levels == 0 {
			continue
		}
		var tags []mediaTag
		for _, tag := range raw.Tags {
			if tag.ID > 0 && tag.Name != "" {
				tags = append(tags, tag)
			}
		}
		items = append(items, Item{ID: raw.ID, URL: link.String(), Thumbnail: site.Thumbnail(link.String()), Kind: kind, Width: raw.Width,
			Height: raw.Height, NSFWLevel: level, Username: raw.Username, Generation: madewith.Read(raw.Meta, raw.Versions), CreatedAt: raw.CreatedAt,
			Source: fmt.Sprintf("https://civitai.com/images/%d", raw.ID), Tags: tags,
			BaseModel: raw.BaseModel, Stats: raw.Stats, Duration: madewith.Seconds(kind, raw.Meta), PostID: raw.PostID})
	}
	return items
}
