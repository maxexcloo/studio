package reddit

import (
	"bufio"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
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

//go:embed migrations/*.sql
var contents embed.FS

type Plugin struct{}
type service struct {
	plugin.Services
	client      *remote.Client
	hosts       []string
	redlib      redlib
	visionModel string
	statuses    *statusCache
}

// redlib names the Redlib site Import embeds and the address it links to, as origins.
type redlib struct {
	EmbedURL string `json:"redlibEmbedUrl,omitempty"`
	URL      string `json:"redlibUrl,omitempty"`
}

var community = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
var errNoMedia = errors.New("Reddit post has no supported media")
var postID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		URL         string   `yaml:"url"`
		Token       string   `yaml:"api-token-env"`
		Hosts       []string `yaml:"media-hosts"`
		VisionModel string   `yaml:"vision-model"`
		RedlibEmbed string   `yaml:"redlib-embed-url"`
		Redlib      string   `yaml:"redlib-url"`
	}
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	for name, value := range map[string]*string{"redlib-embed-url": &cfg.RedlibEmbed, "redlib-url": &cfg.Redlib} {
		if *value == "" {
			continue
		}
		u, err := url.Parse(*value)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return plugin.Contribution{}, fmt.Errorf("%s must be an http or https URL", name)
		}
		*value = u.Scheme + "://" + u.Host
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
	s := &service{Services: deps, client: client, redlib: redlib{cfg.RedlibEmbed, cfg.Redlib}, visionModel: cfg.VisionModel, statuses: &statusCache{entries: map[string]statusEntry{}},
		hosts: append([]string{"i.redd.it", "v.redd.it", "preview.redd.it", "external-preview.redd.it"}, cfg.Hosts...)}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{Migrations: migrations, Events: []string{"bookmark.changed", "feeds.changed"}, Routes: []plugin.Route{
		{Method: "GET", Path: "/subreddits/{name}", Handler: s.feed}, {Method: "GET", Path: "/users/{name}", Handler: s.feed},
		{Method: "GET", Path: "/subreddits/{name}/status", Handler: s.status},
		{Method: "GET", Path: "/feeds", Handler: s.listFeeds}, {Method: "PUT", Path: "/feeds", Handler: s.saveFeeds},
		{Method: "DELETE", Path: "/feeds/{id}", Handler: s.deleteFeed}, {Method: "GET", Path: "/feeds/{id}/posts", Handler: s.feedPosts},
		{Method: "GET", Path: "/redlib", Handler: func(w http.ResponseWriter, _ *http.Request, _ store.Account) {
			plugin.JSON(w, 200, s.redlib)
		}},
		{Method: "GET", Path: "/search", Handler: s.search},
		{Method: "GET", Path: "/posts/{id}", Handler: s.postDetail},
		{Method: "GET", Path: "/resolve", Handler: s.resolve},
		{Method: "POST", Path: "/posts/{id}/import", Handler: s.importMedia},
		{Method: "POST", Path: "/posts/{id}/recreate", Handler: s.recreate},
		{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
		{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
		{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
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

// listingSort reads a listing's sort; a user's posts have no Rising listing.
func listingSort(w http.ResponseWriter, r *http.Request, user bool) (string, bool) {
	sort := r.URL.Query().Get("sort")
	switch sort {
	case "":
		return "new", true
	case "new", "hot", "top", "controversial":
		return sort, true
	case "rising":
		if !user {
			return sort, true
		}
		plugin.Problem(w, 400, "Rising is available for subreddits")
		return "", false
	}
	plugin.Problem(w, 400, "Choose new, hot, top, rising or controversial")
	return "", false
}

func (s *service) feed(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.PathValue("name")
	if !community.MatchString(name) {
		plugin.Problem(w, 400, "Choose a subreddit or user")
		return
	}
	user := strings.Contains(r.Pattern, "/users/")
	sort, ok := listingSort(w, r, user)
	if !ok {
		return
	}
	query, ok := feedQuery(w, r)
	if !ok {
		return
	}
	endpoint := "/r/" + name + "/" + sort + ".json"
	if user {
		endpoint = "/user/" + name + "/submitted.json"
		query.Set("sort", sort)
	}
	s.list(w, r, a, endpoint, query)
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
	return post{}, errNoMedia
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
	post, ok := s.visiblePost(w, r, a, id)
	if !ok {
		return
	}
	if input.Index >= len(post.Media) {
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
		Origin: "reddit", OriginRef: post.URL, OriginDetail: "r/" + post.Subreddit,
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
