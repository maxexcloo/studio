package reddit

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func feedQuery(w http.ResponseWriter, r *http.Request) (url.Values, bool) {
	query := url.Values{"raw_json": {"1"}, "limit": {"30"}}
	if after := r.URL.Query().Get("after"); after != "" {
		if len(after) > 128 {
			plugin.Problem(w, 400, "Choose a valid feed cursor")
			return nil, false
		}
		query.Set("after", after)
	}
	switch period := r.URL.Query().Get("period"); period {
	case "hour", "day", "week", "month", "year", "all":
		query.Set("t", period)
	case "":
	default:
		plugin.Problem(w, 400, "Choose a Reddit time period")
		return nil, false
	}
	return query, true
}

func (s *service) search(w http.ResponseWriter, r *http.Request, a store.Account) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	communityName := r.URL.Query().Get("subreddit")
	if q == "" || len(q) > 256 || communityName != "" && !community.MatchString(communityName) {
		plugin.Problem(w, 400, "Provide a search query and optional subreddit")
		return
	}
	query, ok := feedQuery(w, r)
	if !ok {
		return
	}
	sort := r.URL.Query().Get("sort")
	switch sort {
	case "":
		sort = "relevance"
	case "relevance", "hot", "top", "new", "comments":
	default:
		plugin.Problem(w, 400, "Choose relevance, hot, top, new or comments")
		return
	}
	query.Set("sort", sort)
	query.Set("q", q)
	endpoint := "/search.json"
	if communityName != "" {
		endpoint = "/r/" + communityName + "/search.json"
		query.Set("restrict_sr", "on")
	}
	s.list(w, r, a, endpoint, query)
}

func (s *service) list(w http.ResponseWriter, r *http.Request, a store.Account, endpoint string, query url.Values) {
	var response listing
	if err := s.client.JSON(r.Context(), "GET", endpoint+"?"+query.Encode(), nil, &response); err != nil {
		plugin.Problem(w, 502, "Could not load the Reddit feed")
		return
	}
	items := []post{}
	for _, child := range response.Data.Children {
		if p, ok := s.normalise(child.Data); ok && (!p.NSFW || a.Access.Features["uncensoredModels"]) {
			items = append(items, p)
		}
	}
	plugin.JSON(w, 200, map[string]any{"items": items, "after": response.Data.After})
}

func (s *service) postDetail(w http.ResponseWriter, r *http.Request, a store.Account) {
	if p, ok := s.visiblePost(w, r, a, r.PathValue("id")); ok {
		plugin.JSON(w, 200, p)
	}
}

func (s *service) resolve(w http.ResponseWriter, r *http.Request, a store.Account) {
	u, err := url.Parse(r.URL.Query().Get("url"))
	if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
		plugin.Problem(w, 400, "Provide a Reddit post link")
		return
	}
	id := ""
	host := strings.ToLower(u.Hostname())
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	switch {
	case host == "redd.it" && len(parts) == 1:
		id = parts[0]
	case host == "reddit.com" || strings.HasSuffix(host, ".reddit.com") ||
		(u.Host == s.client.Base.Host && u.Scheme == s.client.Base.Scheme):
		if len(parts) > 3 && (parts[0] == "r" || parts[0] == "u" || parts[0] == "user") {
			parts = parts[2:]
		}
		if len(parts) > 1 && (parts[0] == "comments" || parts[0] == "gallery") {
			id = parts[1]
		}
	}
	if p, ok := s.visiblePost(w, r, a, strings.ToLower(id)); ok {
		plugin.JSON(w, 200, p)
	}
}

func (s *service) visiblePost(w http.ResponseWriter, r *http.Request, a store.Account, id string) (post, bool) {
	if !postID.MatchString(id) {
		plugin.Problem(w, 400, "Choose a Reddit post")
		return post{}, false
	}
	p, err := s.readPost(r.Context(), id)
	if err != nil {
		var upstream *remote.Error
		if errors.Is(err, errNoMedia) || errors.As(err, &upstream) && upstream.Status == 404 {
			plugin.Problem(w, 404, "Reddit post media not found")
		} else {
			plugin.Problem(w, 502, "Could not load the Reddit post")
		}
		return post{}, false
	}
	if p.NSFW && !a.Access.Features["uncensoredModels"] {
		plugin.Problem(w, 404, "Reddit post media not found")
		return post{}, false
	}
	return p, true
}

func (s *service) recreate(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["promptAssistant"] {
		plugin.Problem(w, 403, "Prompt assistant access required")
		return
	}
	if s.Radiance == nil || s.visionModel == "" {
		plugin.Problem(w, 503, "Reddit image recreation is unavailable")
		return
	}
	p, ok := s.visiblePost(w, r, a, r.PathValue("id"))
	if !ok {
		return
	}
	if len(p.Media) != 1 || p.Media[0].Kind != "image" {
		plugin.Problem(w, 400, "Choose a Reddit post with one supported image")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if err := s.Store.CheckModel(ctx, a, s.visionModel); err != nil {
		if errors.Is(err, store.ErrForbidden) || errors.Is(err, store.ErrModelAccess) {
			plugin.Problem(w, 403, "Vision model access required")
		} else {
			plugin.Internal(w, err)
		}
		return
	}
	body, err := s.client.Download(ctx, p.Media[0].URL, s.hosts)
	if err != nil {
		plugin.Problem(w, 502, "Could not download Reddit image")
		return
	}
	defer body.Close()
	const max = 8 << 20
	data, err := io.ReadAll(io.LimitReader(body, max+1))
	if err != nil {
		plugin.Problem(w, 502, "Could not download Reddit image")
		return
	}
	if len(data) > max {
		plugin.Problem(w, 413, "Reddit image is too large")
		return
	}
	mime := http.DetectContentType(data)
	if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
		plugin.Problem(w, 400, "Choose a PNG, JPEG or WebP image")
		return
	}
	result, err := s.Radiance.Caption(ctx, s.visionModel, "data:"+mime+";base64,"+base64.StdEncoding.EncodeToString(data))
	if err != nil {
		plugin.Problem(w, 502, "Radiance could not describe the Reddit image")
		return
	}
	plugin.JSON(w, 200, map[string]string{"prompt": result, "source": p.URL})
}
