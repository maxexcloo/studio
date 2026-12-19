package reddit

import (
	"bufio"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/config"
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
	client *remote.Client
	// files streams media from Redlib for as long as the viewer plays it.
	files *http.Client
	// link is Studio's Redlib as browsers reach it, without a trailing slash, or empty.
	link string
}

var community = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
var postID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)
var shareCode = regexp.MustCompile(`^[A-Za-z0-9]{1,32}$`)

// mediaPath is a post's image or video as Redlib proxies it.
var mediaPath = regexp.MustCompile(`^/(?:img|packaged|preview|redgifs|vid)/[^?#]+(?:\?[^#]*)?$`)

// validPath reports whether raw matches pattern, fits within 4 KiB and contains no dot-segment
// traversal (raw or percent-decoded) in its path component.
func validPath(pattern *regexp.Regexp, raw string) bool {
	if len(raw) > 4096 || !pattern.MatchString(raw) {
		return false
	}
	p, _, _ := strings.Cut(raw, "?")
	decoded, err := url.PathUnescape(p)
	return err == nil && !hasTraversal(p) && !hasTraversal(decoded)
}

func hasTraversal(p string) bool {
	for seg := range strings.SplitSeq(p, "/") {
		if seg == ".." || seg == "." || strings.Contains(seg, `\`) {
			return true
		}
	}
	return false
}

// settings name the plain Redlib, RSS on, that Studio lists Reddit from and downloads post media
// through.
type settings struct {
	Redlib     string `yaml:"redlib-url" doc:"Redlib instance URL with RSS enabled for listing and media import." example:"https://redlib.example.org" app:"true"`
	RedlibLink string `yaml:"redlib-link-url" doc:"Optional browser-facing Redlib URL for outbound links (defaults to reddit.com)." example:"https://redlib.example.org" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.Redlib, "", 60*time.Second)
	if err != nil {
		return plugin.Contribution{}, fmt.Errorf("redlib-url: %w", err)
	}
	if cfg.RedlibLink != "" {
		link, err := url.Parse(cfg.RedlibLink)
		if err != nil || (link.Scheme != "http" && link.Scheme != "https") || link.Host == "" {
			return plugin.Contribution{}, fmt.Errorf("redlib-link-url must be an http or https URL")
		}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 30 * time.Second
	s := &service{Services: deps, client: client, link: strings.TrimRight(cfg.RedlibLink, "/"),
		files: &http.Client{Transport: transport, CheckRedirect: remote.FollowSameHost}}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{Migrations: migrations, Events: []string{"bookmark.changed", "feeds.changed"},
		Posts: &plugin.Posts{Import: s.importPost}, Routes: []plugin.Route{
			{Method: "GET", Path: "/feeds", Handler: s.listFeeds}, {Method: "PUT", Path: "/feeds", Handler: s.saveFeeds},
			{Method: "DELETE", Path: "/feeds/{id}", Handler: s.deleteFeed},
			{Method: "GET", Path: "/listing", Handler: s.listing},
			{Method: "GET", Path: "/metadata", Handler: s.metadata},
			{Method: "GET", Path: "/share", Handler: s.share},
			{Method: "GET", Path: "/site", Handler: s.site},
			{Method: "GET", Path: "/file/{path...}", Handler: s.file},
			{Method: "GET", Path: "/subreddits", Handler: s.subreddits},
			{Method: "GET", Path: "/thumb", Handler: s.thumb},
			{Method: "GET", Path: "/posts/{id}", Handler: s.post},
			{Method: "POST", Path: "/posts/{id}/import", Handler: s.importMedia},
			{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
			{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
			{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
			{Method: "PUT", Path: "/collections/{name}", Handler: s.renameCollection},
			{Method: "DELETE", Path: "/collections/{name}", Handler: s.deleteCollection},
		}}, nil
}

// site names the Redlib Open on Reddit opens, or nothing for reddit.com.
func (s *service) site(w http.ResponseWriter, _ *http.Request, _ store.Account) {
	plugin.JSON(w, 200, struct {
		RedlibURL string `json:"redlibUrl"`
	}{s.link})
}

// importMedia saves one image or video of a post Studio listed.
func (s *service) importMedia(w http.ResponseWriter, r *http.Request, a store.Account) {
	id := r.PathValue("id")
	var input struct {
		Index     int    `json:"index"`
		Kind      string `json:"kind"`
		Path      string `json:"path"`
		Title     string `json:"title"`
		Author    string `json:"author"`
		Subreddit string `json:"subreddit"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !postID.MatchString(id) || input.Index < 0 || (input.Kind != "image" && input.Kind != "video") ||
		!validPath(mediaPath, input.Path) || utf8.RuneCountInString(input.Title) > 300 ||
		(input.Author != "" && !community.MatchString(input.Author)) || !community.MatchString(input.Subreddit) {
		plugin.Problem(w, 400, "Choose a Reddit post's image or video")
		return
	}
	item, err := s.ingest(r.Context(), a, post{ID: id, Title: input.Title, Author: input.Author, Subreddit: input.Subreddit},
		input.Index, input.Kind, input.Path)
	if refused, ok := errors.AsType[importRefused](err); ok {
		plugin.Problem(w, 502, refused.Error())
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 201, item)
}

// importRefused is a post's media Studio couldn't fetch or that isn't an image or video.
type importRefused string

func (e importRefused) Error() string { return string(e) }

// ingest saves one image or video of a post to the account's Uploads, in the post's run.
func (s *service) ingest(ctx context.Context, a store.Account, shown post, index int, kind, path string) (store.Media, error) {
	body, mime, err := s.open(ctx, kind, original(path))
	if err != nil && original(path) != path {
		body, mime, err = s.open(ctx, kind, path)
	}
	if err != nil {
		return store.Media{}, err
	}
	set, err := s.Store.NamedSet(ctx, a.ID, "reddit", shown.ID)
	if err != nil {
		body.Close()
		return store.Media{}, err
	}
	source := "https://www.reddit.com/comments/" + shown.ID + "/"
	metadata, _ := json.Marshal(map[string]string{"source": source, "author": shown.Author, "subreddit": shown.Subreddit})
	return s.Media.Ingest(ctx, importKey(a, shown.ID, index), media.Input{Record: store.Media{
		AccountID: a.ID, Kind: kind, Title: strings.TrimSpace(shown.Title), MIME: mime, SourceMetadata: metadata,
		SetID: &set, Origin: "reddit", OriginRef: source, OriginDetail: "r/" + shown.Subreddit,
	}, Body: body})
}

// importKey names an account's import of a post's image or video, so importing again finds it.
func importKey(a store.Account, id string, index int) string {
	return "reddit:" + strconv.FormatInt(a.ID, 10) + ":" + id + ":" + strconv.Itoa(index)
}

// open downloads one of Redlib's media paths once it proves to be the kind asked for.
func (s *service) open(ctx context.Context, kind, path string) (io.ReadCloser, string, error) {
	body, err := s.client.Download(ctx, s.client.Base.String()+path, nil)
	if err != nil {
		return nil, "", importRefused("Could not download Reddit media")
	}
	reader := bufio.NewReader(body)
	header, _ := reader.Peek(512)
	mime := http.DetectContentType(header)
	if !strings.HasPrefix(mime, kind+"/") {
		body.Close()
		return nil, "", importRefused("Reddit did not return supported media")
	}
	return struct {
		io.Reader
		io.Closer
	}{reader, body}, mime, nil
}

// redditLink is the post a Reddit link names (`reddit.com/r/pics/comments/abc/…`, `redd.it/abc`).
var redditLink = regexp.MustCompile(`^/(?:r/([A-Za-z0-9_]{2,21})/)?comments/([a-z0-9]{1,16})(?:/|$)`)

// importPost saves every image and video of the Reddit post a link names, for MCP's import.
func (s *service) importPost(ctx context.Context, a store.Account, link string) ([]store.Media, bool, error) {
	u, err := url.Parse(link)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, false, nil
	}
	host := strings.ToLower(u.Hostname())
	var id, subreddit string
	switch {
	case host == "redd.it":
		id = strings.ToLower(strings.Trim(u.Path, "/"))
	case host == "reddit.com" || strings.HasSuffix(host, ".reddit.com"):
		if match := redditLink.FindStringSubmatch(u.Path); match != nil {
			subreddit, id = match[1], strings.ToLower(match[2])
		}
	}
	if !postID.MatchString(id) {
		return nil, false, nil
	}
	shown, _, err := s.fetchPost(ctx, id, subreddit)
	if err != nil {
		return nil, true, err
	}
	if shown == nil || len(shown.Media) == 0 {
		return nil, true, importRefused("That Reddit post has no images or videos")
	}
	items := make([]store.Media, 0, len(shown.Media))
	for index, each := range shown.Media {
		item, err := s.ingest(ctx, a, *shown, index, each.Kind, each.Path)
		if err != nil {
			return items, true, err
		}
		items = append(items, item)
	}
	return items, true, nil
}
