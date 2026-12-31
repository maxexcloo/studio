// Package reddit browses Reddit through a Redlib server: its feeds, posts, comments and media, what a person saves
// there, and imports into the gallery.
package reddit

import (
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
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

//go:embed migrations/*.sql
var contents embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Browses Reddit through Redlib and imports posts."
}

type cachedListing struct {
	page    listingPage
	expires time.Time
}

type service struct {
	plugin.Services
	// hiding keeps what each account hid from its listings.
	hiding plugin.Hides
	client *remote.Client
	// files streams media from Redlib for as long as the viewer plays it.
	files   *http.Client
	redgifs *redgifs
	// link is Studio's Redlib as browsers reach it, without a trailing slash, or empty.
	link string
	// blocked holds the subreddits Studio leaves out, lowercased.
	blocked map[string]bool

	listingFlight singleflight.Group
	listingMu     sync.Mutex
	listingCache  map[string]cachedListing

	metaFlight singleflight.Group
	metaSem    chan struct{}
	metaMu     sync.Mutex
	metaCache  map[string]*media.AIMetadata
}

// hides reports whether Studio leaves a subreddit out.
func (s *service) hides(subreddit string) bool { return s.blocked[strings.ToLower(subreddit)] }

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
	Redlib     string   `yaml:"redlib-url" doc:"A Redlib instance with RSS on." example:"https://redlib.example.org" app:"true" required:"true"`
	RedlibLink string   `yaml:"redlib-link-url" doc:"Unset, links open on reddit.com." example:"https://redlib.example.org" app:"true"`
	Blocked    []string `yaml:"blocked-subreddits" doc:"Never listed, suggested or imported, for anyone." example:"[example]" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	s, err := newService(deps, cfg)
	if err != nil {
		return plugin.Contribution{}, err
	}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{Migrations: migrations, Connections: []plugin.Connection{{Name: "Reddit", URL: cfg.Redlib, Uses: "Posts & Imports",
		Settings: []string{"plugins.reddit.redlib-url", "plugins.reddit.redlib-link-url"}, Health: s.health}},
		Posts: &plugin.Posts{Import: s.importPost}, Saved: s.saved, Tools: s.tools(), Routes: []plugin.Route{
			{Method: "GET", Path: "/feeds", Handler: plugin.Handle(s.listFeeds)}, {Method: "PUT", Path: "/feeds", Handler: plugin.Handle(s.saveFeeds)},
			{Method: "GET", Path: "/listing", Handler: plugin.Handle(s.listing)},
			{Method: "GET", Path: "/metadata", Handler: plugin.Raw[mediaQuery, postMetadata]("json", s.metadata)},
			{Method: "GET", Path: "/share", Handler: plugin.Handle(s.share)},
			{Method: "GET", Path: "/site", Handler: plugin.Handle(s.site)},
			{Method: "GET", Path: "/file/{path...}", Handler: plugin.Raw[fileRef, plugin.File]("binary", s.file)},
			{Method: "GET", Path: "/subreddits", Handler: plugin.Raw[subredditQuery, subredditList]("json", s.subredditsRoute)},
			{Method: "GET", Path: "/subreddits/{name}/status", Handler: plugin.Raw[subredditRef, subredditStanding]("json", s.status)},
			{Method: "GET", Path: "/thumb", Handler: plugin.Raw[thumbQuery, plugin.File]("binary", s.thumb)},
			{Method: "GET", Path: "/posts/{id}", Handler: plugin.Handle(s.post)},
			{Method: "GET", Path: "/users/{name}/comments", Handler: plugin.Handle(s.userComments)},
			{Method: "POST", Path: "/posts/{id}/import", Handler: plugin.HandleStatus(201, s.importMedia)},
			{Method: "GET", Path: "/bookmarks", Handler: plugin.Handle(s.bookmarks)},
			{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: plugin.Raw[saveForm, plugin.None]("json", s.saveRoute)},
			{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: plugin.Handle(s.unsave)},
			{Method: "PUT", Path: "/collections/{name}", Handler: plugin.Handle(s.renameCollection)},
			{Method: "DELETE", Path: "/collections/{name}", Handler: plugin.Handle(s.deleteCollection)},
			{Method: "GET", Path: "/hides", Handler: plugin.Handle(s.hiding.Listing)},
			{Method: "PUT", Path: "/hides/{kind}/{key}", Handler: plugin.Handle(s.hiding.Hide)},
			{Method: "DELETE", Path: "/hides/{kind}/{key}", Handler: plugin.Handle(s.hiding.Unhide)},
		}}, nil
}

// newService reads Reddit as the settings say.
func newService(deps plugin.Services, cfg settings) (*service, error) {
	client, err := remote.New(cfg.Redlib, "", 60*time.Second)
	if err != nil {
		return nil, fmt.Errorf("redlib-url: %w", err)
	}
	if cfg.RedlibLink != "" {
		link, err := url.Parse(cfg.RedlibLink)
		if err != nil || (link.Scheme != "http" && link.Scheme != "https") || link.Host == "" {
			return nil, fmt.Errorf("redlib-link-url must be an http or https URL")
		}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 30 * time.Second
	transport.MaxIdleConnsPerHost = 24
	blocked := map[string]bool{}
	for _, name := range cfg.Blocked {
		name = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(name), "r/"))
		if !subredditName.MatchString(name) {
			return nil, fmt.Errorf("blocked-subreddits: %q is not a subreddit name", name)
		}
		blocked[name] = true
	}
	s := &service{Services: deps, client: client, link: strings.TrimRight(cfg.RedlibLink, "/"), blocked: blocked, redgifs: newRedgifs(),
		files:        &http.Client{Transport: transport, CheckRedirect: remote.FollowSameHost},
		listingCache: map[string]cachedListing{}, metaSem: make(chan struct{}, 4), metaCache: map[string]*media.AIMetadata{}}
	s.hiding = plugin.Hides{Services: deps, Source: "reddit", Table: "reddit_hides", Kinds: []string{"post", "user", "subreddit"},
		Changed: func(account int64, change plugin.HideChange) { hidesChanged.Publish(deps.Publish, account, change) }}
	return s, nil
}

var (
	bookmarksChanged = events.Of[bookmarkChange]("reddit.bookmark.changed")
	feedsChanged     = events.Of[feedsChange]("reddit.feeds.changed")
	hidesChanged     = events.Of[plugin.HideChange]("reddit.hides.changed")
)

// bookmarkChange is a post, subreddit or user saved or removed, or with no kind a collection
// renamed or removed.
type bookmarkChange struct {
	Action string `json:"action"`
	Kind   string `json:"kind,omitempty"`
	ID     string `json:"id,omitempty"`
	List   string `json:"list"`
}

type feedsChange struct {
	Action string `json:"action"`
}

// health asks Redlib for its settings page, which it serves without asking Reddit.
func (s *service) health(ctx context.Context) error {
	body, err := s.client.Download(ctx, s.client.Base.String()+"/settings", nil)
	if err != nil {
		return err
	}
	return body.Close()
}

type redlibSite struct {
	RedlibURL string `json:"redlibUrl"`
}

// site names the Redlib Open on Reddit opens, or nothing for reddit.com.
func (s *service) site(context.Context, accounts.Account, plugin.None) (redlibSite, error) {
	return redlibSite{s.link}, nil
}

type importForm struct {
	ID        string `json:"-" path:"id"`
	Index     int    `json:"index"`
	Subreddit string `json:"subreddit"`
}

// importMedia saves one image or video of a post, as Redlib shows the post now.
func (s *service) importMedia(ctx context.Context, a accounts.Account, in importForm) (items.Media, error) {
	if !postID.MatchString(in.ID) || in.Index < 0 || (in.Subreddit != "" && !community.MatchString(in.Subreddit)) {
		return items.Media{}, plugin.ToolError{Message: "Choose one of the post's images or videos"}
	}
	shown, err := s.available(ctx, in.ID, in.Subreddit)
	if err == nil && in.Index >= len(shown.Media) {
		err = media.ImportError{Status: 400, Message: "Choose one of the post's images or videos"}
	}
	var item items.Media
	if err == nil {
		item, err = s.ingest(ctx, a, *shown, in.Index, shown.Media[in.Index])
	}
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		err = plugin.Refuse(refused.Status, refused.Message)
	}
	return item, err
}

// ingest saves one image or video of a post to the account's Uploads, in the post's run.
func (s *service) ingest(ctx context.Context, a accounts.Account, shown post, index int, each postMedia) (items.Media, error) {
	source := "https://www.reddit.com/comments/" + shown.ID + "/"
	from := provenance.Origin{Kind: "reddit", Ref: source, Detail: "r/" + shown.Subreddit}
	// Redlib's MP4 of a Reddit video is its picture alone, so the video is rebuilt from its stream,
	// which has its sound; the MP4 stands in when the stream doesn't rebuild.
	id := vidPath.FindStringSubmatch(each.Path)
	stream := id != nil && each.Kind == "video"
	var input media.Input
	var err error
	if stream {
		input, err = s.openStream(ctx, a, id[1], from)
	}
	if !stream || err != nil {
		input, err = s.open(ctx, a, each.Kind, original(each.Path), from)
		if err != nil && original(each.Path) != each.Path {
			input, err = s.open(ctx, a, each.Kind, each.Path, from)
		}
	}
	if err != nil {
		return items.Media{}, err
	}
	set, err := s.Store.Items.NamedSet(ctx, a.ID, "reddit", shown.ID)
	if err != nil {
		input.Body.Close()
		return items.Media{}, err
	}
	metadata, _ := json.Marshal(map[string]string{"source": source, "author": shown.Author, "subreddit": shown.Subreddit})
	input.Record.Title, input.Record.SourceMetadata, input.Record.SetID = clampText(strings.TrimSpace(shown.Title), items.MaxTitle), metadata, &set
	input.Record.Notes = clampText(strings.TrimSpace(each.Caption), items.MaxNotes)
	if shown.Metadata != nil && shown.Metadata.Prompt != "" {
		input.FallbackMeta = shown.Metadata
	}
	item, err := s.Media.Ingest(ctx, importKey(a, shown.ID, index), input)
	if err != nil {
		return item, err
	}
	plugin.SavesChanged.Publish(s.Publish, a.ID, plugin.Saves{Site: "reddit", Items: []plugin.Save{{Key: shown.ID, Kind: item.Kind, MediaID: item.ID}}})
	return plugin.BringLike(ctx, s.Services, a.ID, item, "SELECT 1 FROM reddit_bookmarks WHERE account_id=? AND kind='post' AND id=?", a.ID, shown.ID)
}

func clampText(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && (s[maxBytes]&0xc0) == 0x80 {
		maxBytes--
	}
	return strings.TrimSpace(s[:maxBytes])
}

// importKey names an account's import of a post's image or video, so importing again finds it.
func importKey(a accounts.Account, id string, index int) string {
	return "reddit:" + strconv.FormatInt(a.ID, 10) + ":" + id + ":" + strconv.Itoa(index)
}

// open downloads one of Redlib's media paths once it proves to be the kind asked for.
func (s *service) open(ctx context.Context, a accounts.Account, kind, path string, from provenance.Origin) (media.Input, error) {
	body, _, err := media.Fetch(ctx, s.files, s.client.Base.String()+s.redgifs.path(ctx, path))
	if err != nil {
		return media.Input{}, err
	}
	return upload(body, a, kind, from)
}

// upload takes downloaded media once it proves to be the kind asked for.
func upload(body io.ReadCloser, a accounts.Account, kind string, from provenance.Origin) (media.Input, error) {
	input, err := media.Upload(body, a.ID, "", from)
	if err == nil && input.Record.Kind != kind {
		input.Body.Close()
		err = media.ErrMediaType
	}
	if err != nil {
		return media.Input{}, media.ImportError{Status: 502, Message: "Reddit did not return supported media"}
	}
	return input, nil
}

// redditLink is the post a Reddit link names (`reddit.com/r/pics/comments/abc/…`,
// `reddit.com/gallery/abc`, `redd.it/abc`), under a subreddit or a user's profile.
var redditLink = regexp.MustCompile(`^/(?:(?:r/([A-Za-z0-9_]{2,21})|u(?:ser)?/[A-Za-z0-9_-]+)/)?(?:comments|gallery)/([a-z0-9]{1,16})(?:/|$)`)

// importPost saves every image and video of the Reddit post a link names, for MCP's import.
func (s *service) importPost(ctx context.Context, a accounts.Account, link string) ([]items.Media, bool, error) {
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
	items, err := s.importAll(ctx, a, id, subreddit)
	return items, true, err
}

// available reads a post an import or a tool names, refusing one Reddit or Studio leaves out.
func (s *service) available(ctx context.Context, id, subreddit string) (*post, error) {
	shown, _, err := s.fetchPost(ctx, id, subreddit, "")
	if err == nil && shown == nil {
		err = media.ImportError{Status: 404, Message: "That Reddit post isn't available"}
	}
	return shown, err
}

// importAll saves every image and video of a post. One that fails doesn't stop the rest; the error
// then says how many are missing.
func (s *service) importAll(ctx context.Context, a accounts.Account, id, subreddit string) ([]items.Media, error) {
	shown, err := s.available(ctx, id, subreddit)
	if err != nil {
		return nil, err
	}
	if len(shown.Media) == 0 {
		return nil, media.ImportError{Status: 422, Message: "That Reddit post has no images or videos"}
	}
	items := make([]items.Media, 0, len(shown.Media))
	var failed error
	for index, each := range shown.Media {
		item, err := s.ingest(ctx, a, *shown, index, each)
		if err != nil {
			failed = err
			continue
		}
		items = append(items, item)
	}
	if missing := len(shown.Media) - len(items); missing > 0 && len(items) > 0 {
		failed = media.ImportError{Status: 502, Message: fmt.Sprintf("%d of the post's %d images and videos couldn't be imported", missing, len(shown.Media))}
	}
	return items, failed
}
