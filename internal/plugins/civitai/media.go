package civitai

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type item struct {
	ID        int64           `json:"id"`
	URL       string          `json:"url"`
	Kind      string          `json:"kind"`
	Width     int             `json:"width"`
	Height    int             `json:"height"`
	NSFWLevel string          `json:"nsfwLevel"`
	Username  string          `json:"username"`
	Meta      json.RawMessage `json:"meta"`
	CreatedAt string          `json:"createdAt,omitempty"`
	Source    string          `json:"source"`
}

type mediaPage struct {
	Items   []item `json:"items"`
	HasNext bool   `json:"hasNext"`
	Next    string `json:"nextCursor"`
}

func (s *service) browse(w http.ResponseWriter, r *http.Request, a store.Account) {
	query, ok := listing(w, r)
	if !ok {
		return
	}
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
	kind := r.URL.Query().Get("kind")
	if kind == "image" || kind == "video" {
		query.Set("type", kind)
	} else if kind != "" {
		plugin.Problem(w, 400, "Choose images or videos")
		return
	}
	result, err := s.readMedia(r.Context(), query, levels)
	if err != nil {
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
	plugin.JSON(w, 200, result)
}

func (s *service) mediaDetail(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Choose a Civitai media ID")
		return
	}
	query := url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}
	levels, _ := ratingLevels("", a)
	items, err := s.readMedia(r.Context(), query, levels)
	if err != nil {
		var upstream *remote.Error
		if errors.As(err, &upstream) && upstream.Status == 404 {
			plugin.Problem(w, 404, "Civitai media not found")
		} else {
			failed(w, err, "Could not load Civitai media")
		}
		return
	}
	for _, record := range items.Items {
		if record.ID == id {
			plugin.JSON(w, 200, record)
			return
		}
	}
	plugin.Problem(w, 404, "Civitai media not found")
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
		result.Items = append(result.Items, item{ID: raw.ID, URL: link.String(), Kind: kind, Width: raw.Width,
			Height: raw.Height, NSFWLevel: level, Username: raw.Username, Meta: raw.Meta, CreatedAt: raw.CreatedAt,
			Source: fmt.Sprintf("https://civitai.com/images/%d", raw.ID)})
	}
	return result, nil
}

// describe writes a prompt that recreates a Civitai image with the configured vision model,
// keeping the image's own negative prompt.
func (s *service) describe(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["promptAssistant"] {
		plugin.Problem(w, 403, "Prompt assistant access required")
		return
	}
	if s.Radiance == nil || s.visionModel == "" {
		plugin.Problem(w, 503, "Civitai image descriptions are unavailable")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Choose a Civitai media ID")
		return
	}
	levels, _ := ratingLevels("", a)
	page, err := s.readMedia(r.Context(), url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}, levels)
	if err != nil {
		failed(w, err, "Could not load Civitai media")
		return
	}
	index := slices.IndexFunc(page.Items, func(i item) bool { return i.ID == id && i.Kind == "image" })
	if index < 0 {
		plugin.Problem(w, 404, "Civitai image not found")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if err := s.Store.CheckModel(ctx, a, s.visionModel); err != nil {
		plugin.Problem(w, 403, "Vision model access required")
		return
	}
	body, err := s.client.Download(ctx, page.Items[index].URL, s.hosts)
	if err != nil {
		plugin.Problem(w, 502, "Could not download the Civitai image")
		return
	}
	defer body.Close()
	const limit = 8 << 20
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || len(data) > limit {
		plugin.Problem(w, 502, "Could not download the Civitai image")
		return
	}
	mime := http.DetectContentType(data)
	if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
		plugin.Problem(w, 400, "Choose a PNG, JPEG or WebP image")
		return
	}
	prompt, err := s.Radiance.Vision(ctx, s.visionModel, describeInstruction,
		[]string{"data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		plugin.Problem(w, 502, "Radiance could not describe the Civitai image")
		return
	}
	var meta struct {
		Negative string `json:"negativePrompt"`
	}
	_ = json.Unmarshal(page.Items[index].Meta, &meta)
	plugin.JSON(w, 200, map[string]string{"prompt": strings.TrimSpace(prompt), "negative": meta.Negative})
}

const describeInstruction = "Write one text-to-image prompt that would recreate this image: the subject, setting, composition, lighting and visual style, in a sentence or two. Use American English spelling. Return only the prompt."
