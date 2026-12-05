package reddit

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

type Plugin struct{}
type service struct {
	plugin.Services
	client *remote.Client
	hosts  []string
}

var community = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
var postID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		URL   string   `yaml:"url"`
		Token string   `yaml:"api-token-env"`
		Hosts []string `yaml:"media-hosts"`
	}
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	var token string
	if cfg.Token != "" {
		var err error
		token, err = plugin.Env("api-token-env", cfg.Token)
		if err != nil {
			return plugin.Contribution{}, err
		}
	}
	client, err := remote.New(cfg.URL, token, 30*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	if deps.Media == nil {
		return plugin.Contribution{}, fmt.Errorf("Reddit requires the media store")
	}
	s := &service{deps, client, append([]string{"i.redd.it", "v.redd.it", "preview.redd.it", "external-preview.redd.it"}, cfg.Hosts...)}
	return plugin.Contribution{Routes: []plugin.Route{
		{Method: "GET", Path: "/subreddits/{name}", Handler: s.feed}, {Method: "GET", Path: "/users/{name}", Handler: s.feed},
		{Method: "POST", Path: "/posts/{id}/import", Handler: s.importMedia},
	}}, nil
}

type asset struct {
	Kind   string `json:"kind"`
	URL    string `json:"url"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
}
type post struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	Author    string  `json:"author"`
	Subreddit string  `json:"subreddit"`
	URL       string  `json:"url"`
	NSFW      bool    `json:"nsfw"`
	CreatedAt int64   `json:"createdAt"`
	Media     []asset `json:"media"`
}
type sourcePost struct {
	ID, Title, Author, Subreddit, Permalink string
	URL                                     string  `json:"url_overridden_by_dest"`
	NSFW                                    bool    `json:"over_18"`
	Created                                 float64 `json:"created_utc"`
	Gallery                                 struct {
		Items []struct {
			ID string `json:"media_id"`
		}
	} `json:"gallery_data"`
	Metadata map[string]struct {
		Status string
		Source struct {
			URL    string `json:"u"`
			MP4    string
			Width  int `json:"x"`
			Height int `json:"y"`
		} `json:"s"`
	} `json:"media_metadata"`
	Secure struct {
		Video struct {
			URL           string `json:"fallback_url"`
			Width, Height int
		} `json:"reddit_video"`
	} `json:"secure_media"`
}
type listing struct {
	Data struct {
		After    string
		Children []struct{ Data sourcePost }
	}
}

func (s *service) normalise(raw sourcePost) (post, bool) {
	if !postID.MatchString(raw.ID) {
		return post{}, false
	}
	p := post{ID: raw.ID, Title: html.UnescapeString(raw.Title), Author: raw.Author, Subreddit: raw.Subreddit,
		URL: "https://www.reddit.com/comments/" + raw.ID + "/", NSFW: raw.NSFW, CreatedAt: int64(raw.Created * 1000), Media: []asset{}}
	add := func(kind, value string, width, height int) {
		value = html.UnescapeString(value)
		u, err := url.Parse(value)
		if err != nil || u.Host == "" || u.User != nil {
			return
		}
		allowed := u.Scheme == s.client.Base.Scheme && u.Host == s.client.Base.Host
		for _, host := range s.hosts {
			if u.Scheme == "https" && u.Port() == "" && strings.EqualFold(u.Hostname(), host) {
				allowed = true
				break
			}
		}
		if allowed {
			p.Media = append(p.Media, asset{kind, u.String(), width, height})
		}
	}
	for _, entry := range raw.Gallery.Items {
		a := raw.Metadata[entry.ID]
		if a.Status != "valid" {
			continue
		}
		if a.Source.MP4 != "" {
			add("video", a.Source.MP4, a.Source.Width, a.Source.Height)
		} else {
			add("image", a.Source.URL, a.Source.Width, a.Source.Height)
		}
	}
	if video := raw.Secure.Video; video.URL != "" {
		add("video", video.URL, video.Width, video.Height)
	}
	if len(p.Media) == 0 {
		if u, err := url.Parse(raw.URL); err == nil {
			switch strings.ToLower(path.Ext(u.Path)) {
			case ".jpg", ".jpeg", ".png", ".webp", ".gif":
				add("image", raw.URL, 0, 0)
			case ".mp4", ".webm":
				add("video", raw.URL, 0, 0)
			}
		}
	}
	return p, len(p.Media) > 0
}

func (s *service) feed(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.PathValue("name")
	if !community.MatchString(name) {
		plugin.Problem(w, 400, "Choose a subreddit or user")
		return
	}
	endpoint := "/r/" + name + "/new.json"
	if strings.Contains(r.Pattern, "/users/") {
		endpoint = "/user/" + name + "/submitted.json"
	}
	query := url.Values{"raw_json": {"1"}, "limit": {"30"}}
	if after := r.URL.Query().Get("after"); after != "" && len(after) <= 128 {
		query.Set("after", after)
	}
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

func (s *service) readPost(ctx context.Context, id string) (post, error) {
	var response []listing
	if err := s.client.JSON(ctx, "GET", "/comments/"+id+".json?raw_json=1", nil, &response); err != nil {
		return post{}, err
	}
	if len(response) > 0 && len(response[0].Data.Children) > 0 {
		raw := response[0].Data.Children[0].Data
		if p, ok := s.normalise(raw); ok && p.ID == id {
			return p, nil
		}
	}
	return post{}, fmt.Errorf("Reddit post has no supported media")
}

func (s *service) importMedia(w http.ResponseWriter, r *http.Request, a store.Account) {
	id := r.PathValue("id")
	var input struct{ Index int }
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !postID.MatchString(id) || input.Index < 0 {
		plugin.Problem(w, 400, "Choose a Reddit post and media index")
		return
	}
	ctx := r.Context()
	post, err := s.readPost(ctx, id)
	if err != nil {
		plugin.Problem(w, 502, "Could not load Reddit post media")
		return
	}
	if (post.NSFW && !a.Access.Features["uncensoredModels"]) || input.Index >= len(post.Media) {
		plugin.Problem(w, 404, "Reddit media not found")
		return
	}
	entry := post.Media[input.Index]
	body, err := s.client.Download(ctx, entry.URL, s.hosts)
	if err != nil {
		plugin.Problem(w, 502, "Could not download Reddit media")
		return
	}
	reader := bufio.NewReader(body)
	header, _ := reader.Peek(512)
	mime := http.DetectContentType(header)
	if !strings.HasPrefix(mime, entry.Kind+"/") {
		body.Close()
		plugin.Problem(w, 502, "Reddit did not return supported media")
		return
	}
	metadata, _ := json.Marshal(map[string]string{"source": post.URL, "author": post.Author, "subreddit": post.Subreddit})
	key := "reddit:" + strconv.FormatInt(a.ID, 10) + ":" + id + ":" + strconv.Itoa(input.Index)
	item, err := s.Media.Ingest(ctx, key, media.Input{Record: store.Media{
		AccountID: a.ID, Kind: entry.Kind, Title: post.Title, Width: entry.Width, Height: entry.Height,
		MIME: mime, Params: metadata, SetID: "reddit:" + id,
	}, Body: struct {
		io.Reader
		io.Closer
	}{reader, body}})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 201, item)
}
