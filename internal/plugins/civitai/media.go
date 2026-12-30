package civitai

import (
	"cmp"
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
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type item struct {
	ID        int64  `json:"id"`
	URL       string `json:"url"`
	Thumbnail string `json:"thumbnail"`
	Kind      string `json:"kind"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	NSFWLevel string `json:"nsfwLevel"`
	Username  string `json:"username"`
	// Generation is how it was made, nil when its post doesn't say.
	Generation *generation `json:"generation,omitempty"`
	CreatedAt  string      `json:"createdAt,omitempty"`
	Source     string      `json:"source"`
	Tags       []mediaTag  `json:"tags,omitempty"`
	BaseModel  string      `json:"baseModel,omitempty"`
	Stats      *mediaStats `json:"stats,omitempty"`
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
	Items   []item `json:"items"`
	HasNext bool   `json:"hasNext"`
	Next    string `json:"nextCursor"`
}

type mediaFilters struct {
	filters
	Kind      string `json:"-" query:"kind"`
	ModelID   string `json:"-" query:"modelId"`
	VersionID string `json:"-" query:"versionId"`
	PostID    string `json:"-" query:"postId"`
	TagID     string `json:"-" query:"tagId"`
}

// browse lists images or videos: those Civitai's filters match, or with ids those asked for.
func (s *service) browse(ctx context.Context, a store.Account, in mediaFilters) (mediaPage, error) {
	query := in.listing(100)
	levels, ok := ratingLevels(in.Rating, a)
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
		records, err := s.getByIDs(ctx, "/images", mediaQuery(url.Values{}, levels), ids)
		if err != nil {
			return mediaPage{}, failed(err, "Could not load Civitai media")
		}
		return s.shownMedia(ctx, a, mediaPage{Items: s.readItems(records, "", levels)})
	}
	if in.Kind == "image" || in.Kind == "video" {
		query.Set("type", in.Kind)
	} else if in.Kind != "" {
		return mediaPage{}, plugin.ToolError{Message: "Choose images or videos"}
	}
	result, err := s.readMedia(ctx, query, levels)
	if err != nil && !notFound(err) {
		return mediaPage{}, failed(err, "Could not load Civitai media")
	}
	return s.shownMedia(ctx, a, result)
}

// shownMedia marks what the account has imported and makes the page's thumbnails ahead of its tiles.
func (s *service) shownMedia(ctx context.Context, a store.Account, result mediaPage) (mediaPage, error) {
	keys := make([]string, len(result.Items))
	for i, media := range result.Items {
		keys[i] = ingestKey(a.ID, media.ID)
	}
	imported, err := s.Store.IngestedMedia(ctx, a.ID, keys)
	if err != nil {
		return mediaPage{}, err
	}
	for i := range result.Items {
		result.Items[i].MediaID = imported[keys[i]]
	}
	sources := make([]string, 0, len(result.Items))
	for _, media := range result.Items {
		if strings.HasPrefix(media.URL, imageHost) {
			sources = append(sources, media.URL)
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, sources, s.fetchRendition)
	return result, nil
}

type mediaRef struct {
	ID int64 `json:"-" path:"id" label:"Civitai media"`
}

// findMedia reads one Civitai image or video, as the account may see it.
func (s *service) findMedia(ctx context.Context, a store.Account, id int64) (item, error) {
	if err := checkID(id, "Civitai media"); err != nil {
		return item{}, err
	}
	query := url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}
	levels, _ := ratingLevels("", a)
	items, err := s.readMedia(ctx, query, levels)
	if err != nil {
		return item{}, unread(err, "Civitai media not found", "Could not load Civitai media")
	}
	for _, record := range items.Items {
		if record.ID == id {
			return record, nil
		}
	}
	return item{}, plugin.Refuse(404, "Civitai media not found")
}

type mediaMetadata struct {
	Metadata *generation `json:"metadata"`
}

// metadata says how an image or video was made.
func (s *service) metadata(ctx context.Context, a store.Account, in mediaRef) (mediaMetadata, error) {
	record, err := s.findMedia(ctx, a, in.ID)
	if err != nil {
		return mediaMetadata{}, err
	}
	made, _ := s.madeWith(ctx, a, record)
	return mediaMetadata{made}, nil
}

// madeWith is how an item was made: what its post says, what an image's own file (Automatic1111's or
// ComfyUI's) adds, and the names Civitai gives its models and LoRAs. It is nil when neither says, and
// false when one couldn't be read just now.
func (s *service) madeWith(ctx context.Context, a store.Account, record item) (*generation, bool) {
	var g generation
	if record.Generation != nil {
		g = *record.Generation
	}
	whole := true
	if record.Kind == "image" {
		file, err := media.FetchAIMetadata(ctx, s.download, record.URL)
		whole = err == nil
		if file != nil {
			g.addFile(*file)
		}
	}
	if g.empty() {
		return nil, whole
	}
	resources, answered := s.named(ctx, a, g.Resources)
	g.Resources = resources
	return &g, whole && answered
}

// metadataRoute answers metadata, for the browser to keep for a day once all of it was read.
func (s *service) metadataRoute(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "Civitai media")
	if !ok {
		return
	}
	record, err := s.findMedia(r.Context(), a, id)
	if plugin.Respond(w, err, "") {
		made, whole := s.madeWith(r.Context(), a, record)
		if whole {
			w.Header().Set("Cache-Control", "private, max-age=86400")
		}
		plugin.JSON(w, 200, mediaMetadata{made})
	}
}

// metaOf is the settings Civitai lists for an item, which it nests one level deeper for one item.
func metaOf(raw json.RawMessage) json.RawMessage {
	var nested struct {
		Meta json.RawMessage `json:"meta"`
	}
	if json.Unmarshal(raw, &nested) == nil && len(nested.Meta) > 0 && nested.Meta[0] == '{' {
		return nested.Meta
	}
	return raw
}

// ingestKey names a Civitai item among what the account imported, so importing it again finds it.
func ingestKey(account, id int64) string { return fmt.Sprintf("civitai:%d:%d", account, id) }

// importMedia saves a Civitai image or video's original to the account's Uploads with what made
// it, its prompt and negative prompt, and who posted it, so the gallery can recreate it and say
// where it came from.
func (s *service) importMedia(ctx context.Context, a store.Account, in mediaRef) (store.Media, error) {
	record, err := s.findMedia(ctx, a, in.ID)
	if err != nil {
		return store.Media{}, err
	}
	body, _, err := media.Fetch(ctx, s.download, record.URL)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		return store.Media{}, plugin.Refuse(refused.Status, refused.Message)
	}
	if err != nil {
		return store.Media{}, plugin.Refuse(502, "Could not fetch the media")
	}
	input, err := media.Upload(body, a.ID, "", provenance.Origin{Kind: "civitai", Ref: record.Source, Detail: record.Username})
	if err == nil && input.Record.Kind != record.Kind {
		input.Body.Close()
		err = media.ErrMediaType
	}
	if err != nil {
		return store.Media{}, plugin.Refuse(502, "Civitai did not return supported media")
	}
	var made generation
	from, _ := s.madeWith(ctx, a, record)
	if from != nil {
		made = *from
	}
	// The settings suit the model that made it, not Studio's, so they stay facts of the source.
	source := map[string]any{"source": record.Source, "author": record.Username}
	if from != nil {
		source["metadata"] = cmp.Or(made.Tool, "Civitai")
		source["model_name"] = made.Model
		source["generation"] = made
	}
	metadata, _ := json.Marshal(source)
	settings := provenance.Settings{Negative: made.Negative}
	if seed, err := strconv.ParseUint(made.Seed, 10, 64); err == nil {
		settings.Seed = &seed
	}
	input.Record.Prompt, input.Record.SourceMetadata, input.Record.Settings = made.Prompt, metadata, settings
	// A post's images and videos join one run, as Reddit's do.
	if record.PostID > 0 {
		set, err := s.Store.NamedSet(ctx, a.ID, "civitai", strconv.FormatInt(record.PostID, 10))
		if err != nil {
			input.Body.Close()
			return store.Media{}, err
		}
		input.Record.SetID = &set
	}
	saved, err := s.Media.Ingest(ctx, ingestKey(a.ID, record.ID), input)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		return store.Media{}, plugin.Refuse(refused.Status, refused.Message)
	}
	if err != nil {
		return saved, err
	}
	plugin.SavesChanged.Publish(s.Publish, a.ID, plugin.Saves{Site: "civitai", Items: []plugin.Save{{Key: strconv.FormatInt(record.ID, 10), Kind: saved.Kind, MediaID: saved.ID}}})
	return plugin.BringLike(ctx, s.Services, a.ID, saved, "SELECT 1 FROM civitai_bookmarks WHERE account_id=? AND kind='media' AND id=?", a.ID, record.ID)
}

// levelBits reads Civitai's rating level, a bit or an older name, as rating level bits.
func levelBits(level string) int {
	switch level {
	case "None":
		return 1
	case "Soft":
		return 2
	case "Mature":
		return 4
	case "X":
		return 8
	}
	n, err := strconv.Atoi(level)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// mediaQuery asks a media listing for the rating levels given, with each item's settings and tags.
func mediaQuery(query url.Values, levels int) url.Values {
	query.Set("browsingLevel", strconv.Itoa(levels))
	query.Set("withMeta", "true")
	query.Set("withTags", "true")
	return query
}

func (s *service) readMedia(ctx context.Context, query url.Values, levels int) (mediaPage, error) {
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
		return mediaPage{Items: []item{}}, nil
	}
	err := s.get(ctx, "/images?"+mediaQuery(query, levels).Encode(), &list)
	if known, refused := mediaBases(err); refused && len(knownBases(query["baseModels"], known)) < len(query["baseModels"]) {
		s.mediaBases.Store(&known)
		return s.readMedia(ctx, query, levels)
	}
	if err != nil {
		return mediaPage{Items: []item{}}, err
	}
	// A model's images page by a number, the rest by text.
	cursor := loose(list.Metadata.NextCursor)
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
func (s *service) readItems(records []json.RawMessage, only string, levels int) []item {
	items := []item{}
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
		if levelBits(level)&levels == 0 {
			continue
		}
		var tags []mediaTag
		for _, tag := range raw.Tags {
			if tag.ID > 0 && tag.Name != "" {
				tags = append(tags, tag)
			}
		}
		items = append(items, item{ID: raw.ID, URL: link.String(), Thumbnail: thumbnail(link.String()), Kind: kind, Width: raw.Width,
			Height: raw.Height, NSFWLevel: level, Username: raw.Username, Generation: readGeneration(raw.Meta, raw.Versions), CreatedAt: raw.CreatedAt,
			Source: fmt.Sprintf("https://civitai.com/images/%d", raw.ID), Tags: tags,
			BaseModel: raw.BaseModel, Stats: raw.Stats, Duration: clipSeconds(kind, raw.Meta), PostID: raw.PostID})
	}
	return items
}
