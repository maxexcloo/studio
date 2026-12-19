package civitai

import (
	"bufio"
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
	ID        int64           `json:"id"`
	URL       string          `json:"url"`
	Thumbnail string          `json:"thumbnail"`
	Kind      string          `json:"kind"`
	Width     int             `json:"width"`
	Height    int             `json:"height"`
	NSFWLevel string          `json:"nsfwLevel"`
	Username  string          `json:"username"`
	Meta      json.RawMessage `json:"meta"`
	CreatedAt string          `json:"createdAt,omitempty"`
	Source    string          `json:"source"`
	Tags      []mediaTag      `json:"tags,omitempty"`
	BaseModel string          `json:"baseModel,omitempty"`
	Stats     *mediaStats     `json:"stats,omitempty"`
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

func (s *service) browse(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := listing(r)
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
	if term := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q"))); term != "" {
		matching := result.Items[:0]
		for _, media := range result.Items {
			var meta struct{ Prompt string }
			_ = json.Unmarshal(media.Meta, &meta)
			if strings.Contains(strings.ToLower(media.Username), term) || strings.Contains(strings.ToLower(meta.Prompt), term) {
				matching = append(matching, media)
			}
		}
		result.Items = matching
	}
	sources := make([]string, 0, len(result.Items))
	for _, media := range result.Items {
		if strings.HasPrefix(media.URL, imageHost) {
			sources = append(sources, media.URL)
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, sources, fetchRendition)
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
		var listed struct {
			Prompt   string          `json:"prompt"`
			Negative string          `json:"negativePrompt"`
			Model    string          `json:"Model"`
			Seed     json.Number     `json:"seed"`
			Comfy    json.RawMessage `json:"comfy"`
		}
		_ = json.Unmarshal(metaOf(record.Meta), &listed)
		if listed.Prompt != "" || listed.Comfy != nil {
			tool := "Civitai"
			if listed.Comfy != nil {
				tool = "ComfyUI"
			}
			found = &media.AIMetadata{Tool: tool, Prompt: listed.Prompt, Negative: listed.Negative, Model: listed.Model,
				Seed: listed.Seed.String()}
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
	var meta struct {
		Prompt   string `json:"prompt"`
		Negative string `json:"negativePrompt"`
	}
	_ = json.Unmarshal(metaOf(record.Meta), &meta)
	metadata, _ := json.Marshal(map[string]string{"source": record.Source, "author": record.Username})
	key := fmt.Sprintf("civitai:%d:%d", a.ID, record.ID)
	saved, err := s.Media.Ingest(r.Context(), key, media.Input{Record: store.Media{
		AccountID: a.ID, Kind: record.Kind, MIME: mime, Prompt: strings.TrimSpace(meta.Prompt), SourceMetadata: metadata,
		Settings: store.Settings{Negative: strings.TrimSpace(meta.Negative)},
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

func (s *service) readMedia(ctx context.Context, query url.Values, levels int) (mediaPage, error) {
	query.Set("browsingLevel", strconv.Itoa(levels))
	query.Set("withMeta", "true")
	query.Set("withTags", "true")
	var list struct {
		Items []struct {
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
		}
		Metadata struct{ NextPage, NextCursor string }
	}
	if err := s.get(ctx, "/images?"+query.Encode(), &list); err != nil {
		return mediaPage{}, err
	}
	result := mediaPage{Items: []item{}, HasNext: list.Metadata.NextPage != "" || list.Metadata.NextCursor != "", Next: list.Metadata.NextCursor}
	for _, raw := range list.Items {
		kind := strings.ToLower(raw.Type)
		if kind == "" {
			kind = "image"
		}
		link, err := url.Parse(raw.URL)
		if raw.ID <= 0 || err != nil || link.Scheme != "https" || link.Host == "" || link.User != nil ||
			(kind != "image" && kind != "video") || (query.Get("type") != "" && query.Get("type") != kind) {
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
		result.Items = append(result.Items, item{ID: raw.ID, URL: link.String(), Thumbnail: thumbnail(link.String()), Kind: kind, Width: raw.Width,
			Height: raw.Height, NSFWLevel: level, Username: raw.Username, Meta: raw.Meta, CreatedAt: raw.CreatedAt,
			Source: fmt.Sprintf("https://civitai.com/images/%d", raw.ID), Tags: tags,
			BaseModel: raw.BaseModel, Stats: raw.Stats})
	}
	return result, nil
}
