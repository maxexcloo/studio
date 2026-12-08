package reddit

import (
	"bufio"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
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
}

var community = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
var postID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)

// mediaPath is a post's image or video as Redlib proxies it.
var mediaPath = regexp.MustCompile(`^/(?:img|packaged|preview|vid)/[^?#]+(?:\?[^#]*)?$`)

// settings name the plain Redlib, RSS on, that Studio lists Reddit from and downloads post media
// through.
type settings struct {
	Redlib string `yaml:"redlib-url" doc:"The Redlib Studio lists Reddit from and downloads imported post media through, a plain Redlib with RSS on." example:"https://redlib.example.com" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.Redlib, "", 60*time.Second)
	if err != nil {
		return plugin.Contribution{}, fmt.Errorf("redlib-url: %w", err)
	}
	s := &service{Services: deps, client: client,
		files: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	migrations, _ := fs.Sub(contents, "migrations")
	return plugin.Contribution{Migrations: migrations, Events: []string{"bookmark.changed", "feeds.changed"}, Routes: []plugin.Route{
		{Method: "GET", Path: "/feeds", Handler: s.listFeeds}, {Method: "PUT", Path: "/feeds", Handler: s.saveFeeds},
		{Method: "DELETE", Path: "/feeds/{id}", Handler: s.deleteFeed},
		{Method: "GET", Path: "/listing", Handler: s.listing},
		{Method: "GET", Path: "/file/{path...}", Handler: s.file},
		{Method: "GET", Path: "/thumb", Handler: s.thumb},
		{Method: "GET", Path: "/posts/{id}", Handler: s.post},
		{Method: "POST", Path: "/posts/{id}/import", Handler: s.importMedia},
		{Method: "GET", Path: "/bookmarks", Handler: s.bookmarks},
		{Method: "PUT", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
		{Method: "DELETE", Path: "/bookmarks/{kind}/{id}", Handler: s.bookmarks},
	}}, nil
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
