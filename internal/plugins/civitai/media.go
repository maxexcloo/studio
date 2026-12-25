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

// browse lists images or videos: those Civitai's filters match, or with ids those asked for.
func (s *service) browse(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := listing(r, 100)
	levels, ok := ratingLevels(r.URL.Query().Get("rating"), a)
	if !ok {
		plugin.Problem(w, 400, "Choose rating levels your account can see")
		return
	}
	if value := r.URL.Query().Get("modelId"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Choose a Civitai model ID")
			return
		}
		query.Set("modelId", strconv.FormatInt(id, 10))
	}
	if value := r.URL.Query().Get("versionId"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Choose a Civitai version ID")
			return
		}
		query.Set("modelVersionId", strconv.FormatInt(id, 10))
	}
	if value := r.URL.Query().Get("postId"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Choose a Civitai post ID")
			return
		}
		query.Set("postId", strconv.FormatInt(id, 10))
	}
	if value := r.URL.Query().Get("tagId"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			plugin.Problem(w, 400, "Choose a Civitai tag ID")
			return
		}
		query.Set("tags", strconv.FormatInt(id, 10))
	}
	if rawIDs := r.URL.Query()["ids"]; len(rawIDs) > 0 {
		ids, valid := parseIDs(rawIDs)
		if !valid {
			plugin.Problem(w, 400, "Choose valid Civitai media IDs")
			return
		}
		records, err := s.getByIDs(r.Context(), "/images", mediaQuery(url.Values{}, levels), ids)
		if err != nil {
			failed(w, err, "Could not load Civitai media")
			return
		}
		s.answerMedia(w, r, a, mediaPage{Items: s.readItems(records, "", levels)})
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind == "image" || kind == "video" {
		query.Set("type", kind)
	} else if kind != "" {
		plugin.Problem(w, 400, "Choose images or videos")
		return
	}
	result, err := s.readMedia(r.Context(), query, levels)
	if err != nil && !notFound(err) {
		failed(w, err, "Could not load Civitai media")
		return
	}
	s.answerMedia(w, r, a, result)
}

// answerMedia marks what the account has imported and makes the page's thumbnails ahead of its tiles.
func (s *service) answerMedia(w http.ResponseWriter, r *http.Request, a store.Account, result mediaPage) {
	keys := make([]string, len(result.Items))
	for i, media := range result.Items {
		keys[i] = ingestKey(a.ID, media.ID)
	}
	imported, err := s.Store.IngestedMedia(r.Context(), a.ID, keys)
	if err != nil {
		plugin.Internal(w, err)
		return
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
	plugin.JSON(w, 200, result)
}

// findMedia reads the Civitai image or video the path names, as the account may see it.
func (s *service) findMedia(w http.ResponseWriter, r *http.Request, a store.Account) (item, bool) {
	id, ok := plugin.PathID(w, r, "id", "Civitai media")
	if !ok {
		return item{}, false
	}
	query := url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}
	levels, _ := ratingLevels("", a)
	items, err := s.readMedia(r.Context(), query, levels)
	if err != nil {
		if notFound(err) {
			plugin.Problem(w, 404, "Civitai media not found")
		} else {
			failed(w, err, "Could not load Civitai media")
		}
		return item{}, false
	}
	for _, record := range items.Items {
		if record.ID == id {
			return record, true
		}
	}
	plugin.Problem(w, 404, "Civitai media not found")
	return item{}, false
}

// metadata says what generation metadata an image carries in its file (Automatic1111 or ComfyUI),
// else what Civitai lists for it, which names ComfyUI when its graph came along.
func (s *service) metadata(w http.ResponseWriter, r *http.Request, a store.Account) {
	record, ok := s.findMedia(w, r, a)
	if !ok {
		return
	}
	var found *media.AIMetadata
	if record.Kind == "image" {
		found, _ = media.FetchAIMetadata(r.Context(), s.download, record.URL)
	}
	if found == nil {
		if g := record.Generation; g != nil && (g.Prompt != "" || g.Tool == "ComfyUI") {
			found = &media.AIMetadata{Tool: cmp.Or(g.Tool, "Civitai"), Prompt: g.Prompt, Negative: g.Negative, Model: g.Model, Seed: g.Seed,
				Sampler: g.Sampler, Scheduler: g.Scheduler, Steps: g.Steps, Guidance: g.Guidance}
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	plugin.JSON(w, 200, struct {
		Metadata *media.AIMetadata `json:"metadata"`
	}{found})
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
func (s *service) importMedia(w http.ResponseWriter, r *http.Request, a store.Account) {
	record, ok := s.findMedia(w, r, a)
	if !ok {
		return
	}
	body, _, err := media.Fetch(r.Context(), s.download, record.URL)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		plugin.Problem(w, refused.Status, refused.Message)
		return
	}
	if err != nil {
		plugin.Problem(w, 502, "Could not fetch the media")
		return
	}
	input, err := media.Upload(body, a.ID, "", store.Origin{Kind: "civitai", Ref: record.Source, Detail: record.Username})
	if err == nil && input.Record.Kind != record.Kind {
		input.Body.Close()
		err = media.ErrMediaType
	}
	if err != nil {
		plugin.Problem(w, 502, "Civitai did not return supported media")
		return
	}
	var made generation
	if record.Generation != nil {
		made = *record.Generation
		made.Resources = s.named(r.Context(), made.Resources)
	}
	// The settings suit the model that made it, not Studio's, so they stay facts of the source.
	source := map[string]any{"source": record.Source, "author": record.Username}
	if record.Generation != nil {
		source["metadata"] = cmp.Or(made.Tool, "Civitai")
		source["model_name"] = made.Model
		source["generation"] = made
	}
	metadata, _ := json.Marshal(source)
	settings := store.Settings{Negative: made.Negative}
	if seed, err := strconv.ParseUint(made.Seed, 10, 64); err == nil {
		settings.Seed = &seed
	}
	input.Record.Prompt, input.Record.SourceMetadata, input.Record.Settings = made.Prompt, metadata, settings
	// A post's images and videos join one run, as Reddit's do.
	if record.PostID > 0 {
		set, err := s.Store.NamedSet(r.Context(), a.ID, "civitai", strconv.FormatInt(record.PostID, 10))
		if err != nil {
			input.Body.Close()
			plugin.Internal(w, err)
			return
		}
		input.Record.SetID = &set
	}
	saved, err := s.Media.Ingest(r.Context(), ingestKey(a.ID, record.ID), input)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		plugin.Problem(w, refused.Status, refused.Message)
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 201, saved)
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
