package civitai

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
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
	// MediaID is the account's own copy, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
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
	query := listing(r, "100")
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
		if req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, record.URL, nil); err == nil {
			req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", media.MaxAIMetadataRead-1))
			if res, err := s.download.Do(req); err == nil {
				if meta, ok := media.ReadAIMetadata(io.LimitReader(res.Body, media.MaxAIMetadataRead)); ok {
					found = &meta
				}
				res.Body.Close()
			}
		}
	}
	if found == nil {
		if g := record.Generation; g != nil && (g.Prompt != "" || g.Tool == "ComfyUI") {
			found = &media.AIMetadata{Tool: cmp.Or(g.Tool, "Civitai"), Prompt: g.Prompt, Negative: g.Negative, Model: g.Model, Seed: g.Seed}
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

var (
	maxImportBytes   int64 = media.MaxUpload
	errMediaTooLarge       = errors.New("Civitai media exceeds the upload limit")
)

type uploadLimitReader struct {
	r         io.Reader
	remaining int64
}

func (u *uploadLimitReader) Read(p []byte) (int, error) {
	n, err := u.r.Read(p)
	u.remaining -= int64(n)
	if u.remaining < 0 {
		return 0, errMediaTooLarge
	}
	return n, err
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
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, record.URL, nil)
	if err != nil {
		plugin.Problem(w, 502, "Could not download Civitai media")
		return
	}
	res, err := s.download.Do(req)
	if err != nil || res.StatusCode != http.StatusOK || res.ContentLength > maxImportBytes {
		if err == nil {
			res.Body.Close()
		}
		plugin.Problem(w, 502, "Could not download Civitai media")
		return
	}
	limited := &uploadLimitReader{r: io.LimitReader(res.Body, maxImportBytes+1), remaining: maxImportBytes}
	reader := bufio.NewReader(limited)
	header, peekErr := reader.Peek(512)
	if errors.Is(peekErr, errMediaTooLarge) {
		res.Body.Close()
		plugin.Problem(w, 502, errMediaTooLarge.Error())
		return
	}
	mime := http.DetectContentType(header)
	if !strings.HasPrefix(mime, record.Kind+"/") {
		res.Body.Close()
		plugin.Problem(w, 502, "Civitai did not return supported media")
		return
	}
	var made generation
	if record.Generation != nil {
		made = *record.Generation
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
	key := ingestKey(a.ID, record.ID)
	saved, err := s.Media.Ingest(r.Context(), key, media.Input{Record: store.Media{
		AccountID: a.ID, Kind: record.Kind, MIME: mime, Prompt: made.Prompt, SourceMetadata: metadata,
		Settings: settings,
		Origin:   "civitai", OriginRef: record.Source, OriginDetail: record.Username,
	}, Body: struct {
		io.Reader
		io.Closer
	}{reader, res.Body}})
	if err != nil {
		if errors.Is(err, errMediaTooLarge) {
			plugin.Problem(w, 502, errMediaTooLarge.Error())
			return
		}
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
	if err := s.get(ctx, "/images?"+mediaQuery(query, levels).Encode(), &list); err != nil {
		return mediaPage{Items: []item{}}, err
	}
	// A model's images page by a number, the rest by text.
	cursor := loose(list.Metadata.NextCursor)
	return mediaPage{Items: s.readItems(list.Items, query.Get("type"), levels),
		HasNext: list.Metadata.NextPage != "" || cursor != "", Next: cursor}, nil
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
			BaseModel: raw.BaseModel, Stats: raw.Stats})
	}
	return items
}
