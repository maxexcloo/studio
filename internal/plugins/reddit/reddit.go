package reddit

import (
	"bufio"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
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
	client *remote.Client
	// files streams media from Redlib for as long as the viewer plays it.
	files *http.Client
	embed string
}

var community = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
var postID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)

// mediaPath is a post's image or video as Redlib proxies it.
var mediaPath = regexp.MustCompile(`^/(?:img|packaged|preview|vid)/[^?#]+(?:\?[^#]*)?$`)

// Configure reads the Redlib site browsers frame (`redlib-embed-url`) and the Redlib Studio's
// server downloads post media through (`redlib-url`), which may be the same site.
type settings struct {
	RedlibEmbed string `yaml:"redlib-embed-url" app:"The Redlib site Import frames to browse Reddit, serving the Studio bridge."`
	Redlib      string `yaml:"redlib-url" app:"The Redlib Studio's server downloads imported post media through, which may be the same site."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	embed, err := url.Parse(cfg.RedlibEmbed)
	if err != nil || (embed.Scheme != "http" && embed.Scheme != "https") || embed.Host == "" {
		return plugin.Contribution{}, fmt.Errorf("redlib-embed-url must be an http or https URL")
	}
	client, err := remote.New(cfg.Redlib, "", 60*time.Second)
	if err != nil {
		return plugin.Contribution{}, fmt.Errorf("redlib-url: %w", err)
	}
	if deps.Media == nil {
		return plugin.Contribution{}, fmt.Errorf("Reddit requires the media store")
	}
	s := &service{Services: deps, client: client, embed: embed.Scheme + "://" + embed.Host,
		files: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{Migrations: migrations, Events: []string{"bookmark.changed", "feeds.changed"}, Routes: []plugin.Route{
		{Method: "GET", Path: "/feeds", Handler: s.listFeeds}, {Method: "PUT", Path: "/feeds", Handler: s.saveFeeds},
		{Method: "DELETE", Path: "/feeds/{id}", Handler: s.deleteFeed},
		{Method: "GET", Path: "/redlib", Handler: s.redlib},
		{Method: "GET", Path: "/listing", Handler: s.listing},
		{Method: "GET", Path: "/file/{path...}", Handler: s.file},
		{Method: "GET", Path: "/thumb", Handler: s.thumb},
		{Method: "POST", Path: "/posts/{id}/import", Handler: s.importMedia},
		{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
		{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
		{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
	}}, nil
}

// redlib names the origin Studio frames Redlib from.
func (s *service) redlib(w http.ResponseWriter, _ *http.Request, _ store.Account) {
	plugin.JSON(w, 200, struct {
		EmbedURL string `json:"redlibEmbedUrl"`
	}{s.embed})
}

// importMedia saves one image or video of the post the Redlib frame shows, as its bridge read it.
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
		len(input.Path) > 4096 || !mediaPath.MatchString(input.Path) || len(input.Title) > 300 ||
		(input.Author != "" && !community.MatchString(input.Author)) || !community.MatchString(input.Subreddit) {
		plugin.Problem(w, 400, "Choose a Reddit post's image or video")
		return
	}
	ctx := r.Context()
	body, err := s.client.Download(ctx, s.client.Base.String()+input.Path, nil)
	if err != nil {
		plugin.Problem(w, 502, "Could not download Reddit media")
		return
	}
	reader := bufio.NewReader(body)
	header, _ := reader.Peek(512)
	mime := http.DetectContentType(header)
	if !strings.HasPrefix(mime, input.Kind+"/") {
		body.Close()
		plugin.Problem(w, 502, "Reddit did not return supported media")
		return
	}
	source := "https://www.reddit.com/comments/" + id + "/"
	metadata, _ := json.Marshal(map[string]string{"source": source, "author": input.Author, "subreddit": input.Subreddit})
	key := "reddit:" + strconv.FormatInt(a.ID, 10) + ":" + id + ":" + strconv.Itoa(input.Index)
	item, err := s.Media.Ingest(ctx, key, media.Input{Record: store.Media{
		AccountID: a.ID, Kind: input.Kind, Title: strings.TrimSpace(input.Title), MIME: mime, Params: metadata,
		SetID: "reddit:" + id, Origin: "reddit", OriginRef: source, OriginDetail: "r/" + input.Subreddit,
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
