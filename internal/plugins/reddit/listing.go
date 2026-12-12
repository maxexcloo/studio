package reddit

import (
	"context"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Redlib's RSS (REDLIB_ENABLE_RSS) carries each post's title, author, link, date and media, built
// from Reddit's JSON, and passes `after` through to Reddit, so Studio lists Redlib's pages natively.

type post struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Author    string `json:"author"`
	Subreddit string `json:"subreddit"`
	// Created is when it was posted, in Unix seconds.
	Created int64       `json:"created"`
	Media   []postMedia `json:"media"`
}

// postMedia is one image or video of a post. Path is Redlib's, as Import takes it; File and
// Thumbnail are Studio's URLs for showing it, and Stream a video's HLS playlist with its sound.
type postMedia struct {
	Kind      string `json:"kind"`
	Path      string `json:"path"`
	File      string `json:"file"`
	Stream    string `json:"stream,omitempty"`
	Thumbnail string `json:"thumbnail"`
	// still is the Redlib path its thumbnail is made from: the image, or a video's poster.
	still string
}

type listingPage struct {
	Items []post `json:"items"`
	// Next is Reddit's `after` for the following page, empty at the end.
	Next string `json:"next"`
}

// Redlib lists 25 posts a page; a shorter page is the last.
const pageSize = 25

var (
	listingSorts = `(?:hot|new|top|rising|controversial|best)`
	frontRoute   = regexp.MustCompile(`^/(` + listingSorts + `)?$`)
	subRoute     = regexp.MustCompile(`^/r/([A-Za-z0-9_+]+)(?:/(` + listingSorts + `))?$`)
	userRoute    = regexp.MustCompile(`^/u(?:ser)?/([A-Za-z0-9_-]{1,20})(?:/(?:submitted|overview))?$`)
	searchRoute  = regexp.MustCompile(`^(/r/[A-Za-z0-9_+]+)?/search$`)
	afterID      = regexp.MustCompile(`^t3_[a-z0-9]{1,16}$`)
	permalink    = regexp.MustCompile(`^/r/([A-Za-z0-9_]+)/comments/([a-z0-9]{1,16})/`)
	// A post's media, in order, before its text: images, and videos with their poster.
	mediaTags = regexp.MustCompile(`<img src="([^"]+)"|<video[^>]*?poster="([^"]*)"[^>]*><source src="([^"]+)"`)
	vidPath   = regexp.MustCompile(`^/vid/([a-z0-9]+)/`)
)

// feedPath is the RSS feed of a Redlib listing path, keeping only the query it understands.
func feedPath(raw, after string) (string, bool) {
	page, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || page.Host != "" || page.Scheme != "" {
		return "", false
	}
	route := strings.TrimSuffix(page.Path, "/")
	if route == "" {
		route = "/"
	}
	var feed string
	if match := frontRoute.FindStringSubmatch(route); match != nil {
		feed = "/" + match[1] + ".rss"
	} else if match := subRoute.FindStringSubmatch(route); match != nil {
		feed = "/r/" + match[1]
		if match[2] != "" {
			feed += "/" + match[2]
		}
		feed += ".rss"
	} else if match := userRoute.FindStringSubmatch(route); match != nil {
		feed = "/user/" + match[1] + "/submitted.rss"
	} else if match := searchRoute.FindStringSubmatch(route); match != nil && page.Query().Get("q") != "" {
		feed = match[1] + "/search.rss"
	} else {
		return "", false
	}
	query := url.Values{}
	for _, name := range []string{"q", "restrict_sr", "sort", "t", "type"} {
		if value := page.Query().Get(name); value != "" {
			query.Set(name, value)
		}
	}
	if after != "" {
		if !afterID.MatchString(after) {
			return "", false
		}
		query.Set("after", after)
	}
	if len(query) > 0 {
		feed += "?" + query.Encode()
	}
	return feed, true
}

type rssFeed struct {
	Items []struct {
		Title   string `xml:"title"`
		Link    string `xml:"link"`
		Author  string `xml:"author"`
		PubDate string `xml:"pubDate"`
		Content string `xml:"http://purl.org/rss/1.0/modules/content/ encoded"`
	} `xml:"channel>item"`
}

// sitePath is the Redlib path of one of its absolute URLs, when it names proxied media.
func sitePath(raw string) string {
	link, err := url.Parse(html.UnescapeString(raw))
	if err != nil {
		return ""
	}
	path := link.EscapedPath()
	if link.RawQuery != "" {
		path += "?" + link.RawQuery
	}
	if !mediaPath.MatchString(path) {
		return ""
	}
	return path
}

// shown is one of a post's media with Studio's URLs for showing it.
func shown(kind, path, still string) postMedia {
	item := postMedia{Kind: kind, Path: path, File: "/api/plugins/reddit/file" + path, still: still}
	if still != "" {
		item.Thumbnail = "/api/plugins/reddit/thumb?" + url.Values{"path": {still}}.Encode()
	}
	if id := vidPath.FindStringSubmatch(path); id != nil {
		item.Stream = "/api/plugins/reddit/file/hls/" + id[1] + "/HLSPlaylist.m3u8"
	}
	return item
}

// comment is one of a post's comments; Body is the HTML Reddit renders it as.
type comment struct {
	Author  string `json:"author"`
	Created int64  `json:"created"`
	Body    string `json:"body"`
}

// rssDate reads an RSS date, in Unix seconds, or 0.
func rssDate(value string) int64 {
	if posted, err := time.Parse("Mon, 2 Jan 2006 15:04:05 -0700", value); err == nil {
		return posted.Unix()
	}
	return 0
}

// readFeed reads a feed's posts that have images or videos, and the page after it. A post's own
// feed also holds its comments, newest first, which link to no post.
func readFeed(body io.Reader) (listingPage, []comment, error) {
	var raw rssFeed
	if err := xml.NewDecoder(body).Decode(&raw); err != nil {
		return listingPage{}, nil, err
	}
	page := listingPage{Items: []post{}}
	comments := []comment{}
	for _, item := range raw.Items {
		link, err := url.Parse(item.Link)
		if err != nil {
			continue
		}
		match := permalink.FindStringSubmatch(link.Path)
		if match == nil {
			if item.Author != "" && item.Content != "" {
				comments = append(comments, comment{Author: item.Author, Created: rssDate(item.PubDate), Body: item.Content})
			}
			continue
		}
		page.Next = "t3_" + match[2]
		entry := post{ID: match[2], Title: html.UnescapeString(item.Title), Author: item.Author, Subreddit: match[1],
			Created: rssDate(item.PubDate), Media: []postMedia{}}
		// The post's text follows its media and may hold pictures of its own.
		content, _, _ := strings.Cut(item.Content, "<!-- SC_OFF -->")
		for _, tag := range mediaTags.FindAllStringSubmatch(content, -1) {
			if image := sitePath(tag[1]); image != "" {
				entry.Media = append(entry.Media, shown("image", image, image))
			} else if video := sitePath(tag[3]); video != "" {
				entry.Media = append(entry.Media, shown("video", video, sitePath(tag[2])))
			}
		}
		if len(entry.Media) > 0 {
			page.Items = append(page.Items, entry)
		}
	}
	if len(raw.Items) < pageSize {
		page.Next = ""
	}
	return page, comments, nil
}

// listing answers a Redlib listing page (`path`, as the browser's place menu names it) after a
// post (`after`), with the first picture of each post warming as a thumbnail.
func (s *service) listing(w http.ResponseWriter, r *http.Request, _ store.Account) {
	feed, ok := feedPath(r.URL.Query().Get("path"), r.URL.Query().Get("after"))
	if !ok {
		plugin.Problem(w, 400, "Choose a subreddit, user, search or the front page")
		return
	}
	body, err := s.client.Download(r.Context(), s.client.Base.String()+feed, nil)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		plugin.Problem(w, 502, "Redlib didn't answer; try again shortly")
		return
	}
	defer body.Close()
	page, _, err := readFeed(body)
	if err != nil {
		plugin.Problem(w, 502, "Redlib answered with a feed Studio can't read")
		return
	}
	stills := []string{}
	for _, entry := range page.Items {
		if still := entry.Media[0].still; still != "" {
			stills = append(stills, still)
		}
	}
	s.Media.WarmRemoteThumbs(s.Context, stills, s.fetchMedia)
	plugin.JSON(w, 200, page)
}

// fetchMedia reads one of Redlib's media paths.
func (s *service) fetchMedia(path string) func(context.Context) (io.ReadCloser, error) {
	return func(ctx context.Context) (io.ReadCloser, error) {
		return s.client.Download(ctx, s.client.Base.String()+path, nil)
	}
}

func (s *service) thumb(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := r.URL.Query().Get("path")
	if len(path) > 4096 || !mediaPath.MatchString(path) {
		plugin.Problem(w, 400, "Choose a Reddit image or video")
		return
	}
	s.Media.RemoteThumb(w, r, path, s.fetchMedia(path))
}

// filePath is media the viewer shows through Studio, HLS playlists and their parts included.
var filePath = regexp.MustCompile(`^/(?:hls|img|packaged|preview|redgifs|vid)/[^?#]+(?:\?[^#]*)?$`)

// fileTypes are the answers passed on; anything else, such as Redlib's error pages, is not.
var fileTypes = regexp.MustCompile(`^(?:image|video|audio)/|^application/(?:vnd\.apple\.mpegurl|x-mpegurl)`)

// file streams one of Redlib's media files, ranges included. A playlist's relative parts resolve
// under the same route.
func (s *service) file(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := "/" + r.PathValue("path")
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	if len(path) > 4096 || !filePath.MatchString(path) {
		plugin.Problem(w, 400, "Choose a Reddit image or video")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.client.Base.String()+path, nil)
	if err != nil {
		plugin.Problem(w, 400, "Choose a Reddit image or video")
		return
	}
	if ranges := r.Header.Get("Range"); ranges != "" {
		req.Header.Set("Range", ranges)
	}
	res, err := s.files.Do(req)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		plugin.Problem(w, 502, "Redlib didn't answer; try again shortly")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusPartialContent {
		plugin.Problem(w, 502, "Reddit didn't send this image or video")
		return
	}
	if !fileTypes.MatchString(strings.ToLower(res.Header.Get("Content-Type"))) {
		plugin.Problem(w, 502, "Reddit did not return supported media")
		return
	}
	for _, name := range []string{"Accept-Ranges", "Content-Length", "Content-Range", "Content-Type"} {
		if value := res.Header.Get(name); value != "" {
			w.Header().Set(name, value)
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

// post answers one post, as a pasted link names it, with its comments, newest first: its own feed
// on Redlib (`/r/<subreddit>/comments/<id>.rss`), which Redlib builds from Reddit's thread.
func (s *service) post(w http.ResponseWriter, r *http.Request, _ store.Account) {
	id, subreddit := r.PathValue("id"), r.URL.Query().Get("subreddit")
	if !postID.MatchString(id) || (subreddit != "" && !community.MatchString(subreddit)) {
		plugin.Problem(w, 400, "Choose a Reddit post")
		return
	}
	shown, comments, err := s.fetchPost(r.Context(), id, subreddit)
	if err != nil {
		plugin.Problem(w, 502, err.Error())
		return
	}
	plugin.JSON(w, 200, struct {
		Post     *post     `json:"post"`
		Comments []comment `json:"comments"`
	}{shown, comments})
}

// fetchPost reads a post and its comments from its own feed; the post is nil when it has no images
// or videos.
func (s *service) fetchPost(ctx context.Context, id, subreddit string) (*post, []comment, error) {
	feed := "/comments/" + id + ".rss"
	if subreddit != "" {
		feed = "/r/" + subreddit + feed
	}
	body, err := s.client.Download(ctx, s.client.Base.String()+feed, nil)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		return nil, nil, importRefused("Redlib didn't answer; try again shortly")
	}
	defer body.Close()
	page, comments, err := readFeed(body)
	if err != nil {
		return nil, nil, importRefused("Redlib answered with a feed Studio can't read")
	}
	for i := range page.Items {
		if page.Items[i].ID == id {
			return &page.Items[i], comments, nil
		}
	}
	return nil, comments, nil
}

// metadata says whether a post's image carries generation metadata (Automatic1111 or ComfyUI), and
// what it says, reading only the head of the file, where PNG writers put it.
func (s *service) metadata(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := r.URL.Query().Get("path")
	if len(path) > 4096 || !mediaPath.MatchString(path) {
		plugin.Problem(w, 400, "Choose a Reddit image")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.client.Base.String()+path, nil)
	if err != nil {
		plugin.Problem(w, 400, "Choose a Reddit image")
		return
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", media.MaxAIMetadataRead-1))
	res, err := s.files.Do(req)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		plugin.Problem(w, 502, "Redlib didn't answer; try again shortly")
		return
	}
	defer res.Body.Close()
	var found *media.AIMetadata
	if res.StatusCode == http.StatusOK || res.StatusCode == http.StatusPartialContent {
		if meta, ok := media.ReadAIMetadata(io.LimitReader(res.Body, media.MaxAIMetadataRead)); ok {
			found = &meta
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	plugin.JSON(w, 200, struct {
		Metadata *media.AIMetadata `json:"metadata"`
	}{found})
}

// share resolves a Reddit share link, /r/<subreddit>/s/<code>, to its post: Redlib follows Reddit's
// redirect for it and answers with the post's own address.
func (s *service) share(w http.ResponseWriter, r *http.Request, _ store.Account) {
	subreddit, code := r.URL.Query().Get("subreddit"), r.URL.Query().Get("code")
	if !community.MatchString(subreddit) || !shareCode.MatchString(code) {
		plugin.Problem(w, 400, "Choose a Reddit share link")
		return
	}
	to, err := s.client.Redirect(r.Context(), "/r/"+subreddit+"/s/"+code)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		plugin.Problem(w, 502, "Redlib didn't answer; try again shortly")
		return
	}
	target, _ := url.Parse(to)
	if target == nil {
		target = &url.URL{}
	}
	found := permalink.FindStringSubmatch(target.Path)
	if found == nil {
		plugin.Problem(w, 404, "Reddit has no post for that share link")
		return
	}
	plugin.JSON(w, 200, struct {
		ID        string `json:"id"`
		Subreddit string `json:"subreddit"`
	}{found[2], found[1]})
}
