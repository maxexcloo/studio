package reddit

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"encoding/xml"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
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
	// Text is the post's own text, as the HTML Reddit renders it as.
	Text string `json:"text,omitempty"`
	// Link is the page a link post points to, and Preview its small picture.
	Link    string `json:"link,omitempty"`
	Preview string `json:"preview,omitempty"`
	Flair   string `json:"flair,omitempty"`
	// Score is missing while Reddit hides it.
	Score    *int `json:"score,omitempty"`
	Comments int  `json:"comments"`
	NSFW     bool `json:"nsfw,omitempty"`
	Spoiler  bool `json:"spoiler,omitempty"`
	// Metadata is the generation prompt its text shares.
	Metadata *media.AIMetadata `json:"metadata,omitempty"`
}

// postMedia is one image or video of a post. Path is Redlib's, as Import takes it; File and
// Thumbnail are Studio's URLs for showing it, and Stream a video's HLS playlist with its sound.
type postMedia struct {
	Kind      string `json:"kind"`
	Path      string `json:"path"`
	File      string `json:"file"`
	Stream    string `json:"stream,omitempty"`
	Thumbnail string `json:"thumbnail"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	// Shape is its still's width over height, where Studio has made that already.
	Shape float64 `json:"shape,omitempty"`
	// Caption is a gallery image's own, which only the post's page carries.
	Caption string `json:"caption,omitempty"`
	// MediaID is the account's gallery item, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
	// still is the Redlib path its thumbnail is made from: the image, or a video's poster, else the video.
	still string
}

type listingPage struct {
	Items []post `json:"items"`
	// Next is Reddit's `after` for the following page, empty at the end.
	Next string `json:"next"`
	// About describes the subreddit on its first page.
	About *subredditInfo `json:"about,omitempty"`
	// Searched marks a user's posts found by a search, their profile listing none.
	Searched bool `json:"searched,omitempty"`
}

var (
	listingSorts = `(?:hot|new|top|rising|controversial|best)`
	frontRoute   = regexp.MustCompile(`^/(` + listingSorts + `)?$`)
	subRoute     = regexp.MustCompile(`^/r/([A-Za-z0-9_+-]+)(?:/(` + listingSorts + `))?$`)
	userRoute    = regexp.MustCompile(`^/u(?:ser)?/([A-Za-z0-9_-]{1,20})(?:/(?:submitted|overview))?$`)
	searchRoute  = regexp.MustCompile(`^(/r/[A-Za-z0-9_+-]+)?/search$`)
	afterID      = regexp.MustCompile(`^t[13]_[a-z0-9]{1,16}$`)
	permalink    = regexp.MustCompile(`^/(r|u|user)/([A-Za-z0-9_-]+)/comments/([a-z0-9]{1,16})(?:/|$)`)
	// A post's media, in order, before its text: images, and videos with their poster.
	mediaTags = regexp.MustCompile(`<img src="([^"]+)"|<video[^>]*?poster="([^"]*)"[^>]*><source src="([^"]+)"`)
	vidPath   = regexp.MustCompile(`^/vid/([a-z0-9]+)/`)
)

// listingPath is a Redlib listing's route and query, keeping only the query it understands.
func listingPath(raw, after string) (route, query string, ok bool) {
	page, err := url.Parse(raw)
	if err != nil || len(raw) > 4096 || page.Host != "" || page.Scheme != "" {
		return "", "", false
	}
	route = strings.TrimSuffix(page.Path, "/")
	if route == "" {
		route = "/"
	}
	if match := userRoute.FindStringSubmatch(route); match != nil {
		route = "/user/" + match[1] + "/submitted"
	} else if searchRoute.MatchString(route) {
		if page.Query().Get("q") == "" {
			return "", "", false
		}
	} else if !frontRoute.MatchString(route) && !subRoute.MatchString(route) {
		return "", "", false
	}
	values := url.Values{}
	for _, name := range []string{"q", "restrict_sr", "sort", "t", "type"} {
		if value := page.Query().Get(name); value != "" {
			values.Set(name, value)
		}
	}
	if after != "" {
		if !afterID.MatchString(after) {
			return "", "", false
		}
		values.Set("after", after)
	}
	if query = values.Encode(); query != "" {
		query = "?" + query
	}
	return route, query, true
}

// searchMore asks for a search's nth further slice.
var searchMore = regexp.MustCompile(`^more:([0-9]{1,2})$`)

// searchSlice is the nth further slice of a search: Reddit answers a search with a handful of
// posts and no next page, so Studio goes on with the same search over each shorter time range and
// then by each other sort. It is false past the last.
func searchSlice(raw string, n int) (string, bool) {
	page, err := url.Parse(raw)
	if err != nil || !searchRoute.MatchString(strings.TrimSuffix(page.Path, "/")) {
		return "", false
	}
	query := page.Query()
	sort, period := cmp.Or(query.Get("sort"), "relevance"), cmp.Or(query.Get("t"), "all")
	ranges := []string{"all", "year", "month", "week", "day", "hour"}
	ranges = ranges[max(slices.Index(ranges, period), 0):]
	for i, each := range slices.Compact(append([]string{sort}, slices.DeleteFunc([]string{"relevance", "top", "hot", "comments", "new"},
		func(other string) bool { return other == sort })...)) {
		for j, t := range ranges {
			// New lists the same posts whatever the range, and the first slice is the search itself.
			if (i == 0 && j == 0) || (each == "new" && j > 0) {
				continue
			}
			if n == 0 {
				query.Set("sort", each)
				query.Set("t", t)
				return page.Path + "?" + query.Encode(), true
			}
			n--
		}
	}
	return "", false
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
	if !validPath(mediaPath, path) {
		return ""
	}
	return path
}

// thumbURL names the edge too, so a browser that kept a smaller one asks again.
func thumbURL(path string) string {
	return "/api/plugins/reddit/thumb?" + url.Values{"edge": {strconv.Itoa(media.RemoteEdge)}, "path": {path}}.Encode()
}

// shown is one of a post's media with Studio's URLs for showing it.
func shown(kind, path, still string) postMedia {
	item := postMedia{Kind: kind, Path: path, File: "/api/plugins/reddit/file" + path, still: still}
	if still != "" {
		item.Thumbnail = thumbURL(still)
	}
	if id := vidPath.FindStringSubmatch(path); id != nil {
		item.Stream = "/api/plugins/reddit/file/hls/" + id[1] + "/HLSPlaylist.m3u8"
	}
	return item
}

// comment is one of a post's comments; Body is the HTML Reddit renders it as, and Depth how many
// comments it replies beneath.
type comment struct {
	Author  string `json:"author"`
	Created int64  `json:"created"`
	Body    string `json:"body"`
	Score   *int   `json:"score,omitempty"`
	Depth   int    `json:"depth"`
	// OP marks the post's own author.
	OP       bool              `json:"op,omitempty"`
	Metadata *media.AIMetadata `json:"metadata,omitempty"`
	// The post a user's comment answers, on their page of comments.
	Post *commentedPost `json:"post,omitempty"`
}

type commentedPost struct {
	ID        string `json:"id"`
	Subreddit string `json:"subreddit"`
	Title     string `json:"title"`
}

// rssDate reads an RSS date, in Unix seconds, or 0.
func rssDate(value string) int64 {
	if posted, err := time.Parse("Mon, 2 Jan 2006 15:04:05 -0700", value); err == nil {
		return posted.Unix()
	}
	return 0
}

// readMedia is the images and videos of a post's HTML, in order.
func readMedia(content string) []postMedia {
	found := []postMedia{}
	for _, tag := range mediaTags.FindAllStringSubmatch(content, -1) {
		if image := sitePath(tag[1]); image != "" {
			found = append(found, shown("image", image, image))
		} else if video := sitePath(tag[3]); video != "" {
			// A video without a poster shows its own first frame.
			found = append(found, shown("video", video, cmp.Or(sitePath(tag[2]), video)))
		}
	}
	return found
}

// readFeed reads a feed's posts, and the page after its last one. A post's own feed also holds its
// comments, newest first, which link to no post.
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
		page.Next = "t3_" + match[3]
		subreddit := match[2]
		if match[1] != "r" {
			subreddit = "u_" + subreddit
		}
		entry := post{ID: match[3], Title: html.UnescapeString(item.Title), Author: item.Author, Subreddit: subreddit,
			Created: rssDate(item.PubDate)}
		// The post's text follows its media; its own pictures stand in when it has no other.
		lead, text := item.Content, ""
		if at := strings.Index(item.Content, `<div class="md">`); at >= 0 {
			lead, text = item.Content[:at], item.Content[at:]
		}
		entry.Media, entry.Text = readMedia(lead), text
		if len(entry.Media) == 0 {
			entry.Media = readMedia(text)
		}
		if text != "" {
			entry.Metadata = promptIn(text)
		}
		page.Items = append(page.Items, entry)
	}
	return page, comments, nil
}

type listingQuery struct {
	Path  string `json:"-" query:"path"`
	After string `json:"-" query:"after"`
}

// listing answers a Redlib listing page (`path`, as the browser's place menu names it) after a
// post (`after`), with the first picture of each post warming as a thumbnail. A user's profile
// that lists nothing, as a hidden or suspended one does, answers with a search for their posts.
func (s *service) listing(ctx context.Context, a store.Account, in listingQuery) (listingPage, error) {
	raw, after := in.Path, in.After
	author, searched := "", false
	if page, err := url.Parse(raw); err == nil {
		if match := userRoute.FindStringSubmatch(strings.TrimSuffix(page.Path, "/")); match != nil {
			author = "/search?q=author%3A" + match[1] + "&sort=new&t=all"
		}
	}
	// A search's pages after its first name themselves, as the address stays the profile's.
	if rest, ok := strings.CutPrefix(after, "search:"); ok && author != "" {
		raw, after, searched = author, rest, true
	}
	page, status, problem := s.read(ctx, raw, after)
	if author != "" && !searched && after == "" && status != 400 && len(page.Items) == 0 {
		if found, failed, _ := s.read(ctx, author, ""); failed == 0 && len(found.Items) > 0 {
			page, status, searched = found, 0, true
		}
	}
	if status != 0 {
		return listingPage{}, plugin.Refuse(status, problem)
	}
	if searched {
		page.Searched = true
		if page.Next != "" {
			page.Next = "search:" + page.Next
		}
	}
	stills := []string{}
	for _, each := range page.Items {
		if shown := each.Media; len(shown) > 0 && shown[0].still != "" {
			stills = append(stills, shown[0].still)
			if w, h := s.Media.RemoteThumbSize(shown[0].still); h > 0 {
				shown[0].Shape = float64(w) / float64(h)
			}
		}
	}
	if err := s.markImported(ctx, a, page.Items); err != nil {
		return listingPage{}, err
	}
	s.Media.WarmRemoteThumbs(s.Context, stills, s.fetchMedia)
	return page, nil
}

// cloneListing copies Items and each post's Media slice so per-account markImported never mutates cached pages.
func cloneListing(p listingPage) listingPage {
	items := make([]post, len(p.Items))
	for i, item := range p.Items {
		if len(item.Media) > 0 {
			item.Media = slices.Clone(item.Media)
		}
		items[i] = item
	}
	p.Items = items
	return p
}

// read lists one of Redlib's pages, or says why not as a status and a message.
func (s *service) read(ctx context.Context, raw, after string) (listingPage, int, string) {
	search, slice, cursor := raw, 0, after
	if match := searchMore.FindStringSubmatch(after); match != nil {
		slice, _ = strconv.Atoi(match[1])
		raw, _ = searchSlice(search, slice)
		slice, cursor = slice+1, ""
	}
	route, query, ok := listingPath(raw, cursor)
	if !ok {
		return listingPage{}, 400, "Choose a subreddit, user, search or the front page"
	}
	if match := subRoute.FindStringSubmatch(route); match != nil {
		subs := strings.Split(match[1], "+")
		if !slices.ContainsFunc(subs, func(sub string) bool { return !s.hides(sub) }) {
			return listingPage{Items: []post{}}, 0, ""
		}
	}
	cacheKey := route + query + "\x00" + search + "\x00" + strconv.Itoa(slice)
	if s.listingCache != nil {
		s.listingMu.Lock()
		if hit, ok := s.listingCache[cacheKey]; ok && time.Now().Before(hit.expires) {
			s.listingMu.Unlock()
			return cloneListing(hit.page), 0, ""
		}
		s.listingMu.Unlock()
	}
	type readResult struct {
		page    listingPage
		status  int
		problem string
	}
	resCh := s.listingFlight.DoChan(cacheKey, func() (any, error) {
		baseCtx := s.Context
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		fctx, cancel := context.WithTimeout(baseCtx, 45*time.Second)
		defer cancel()
		detailsCtx, cancelDetails := context.WithCancel(fctx)
		defer cancelDetails()
		details := s.details(detailsCtx, route+query)
		body, err := s.client.Download(fctx, s.client.Base.String()+route+".rss"+query, nil)
		if err != nil {
			cancelDetails()
			slog.Warn("Redlib request failed", "error", err)
			return readResult{status: 502, problem: "Reddit didn't answer; try again shortly"}, nil
		}
		defer body.Close()
		page, _, err := readFeed(body)
		if err != nil {
			cancelDetails()
			return readResult{status: 502, problem: "Reddit answered with a feed Studio can't read"}, nil
		}
		page.Items = slices.DeleteFunc(page.Items, func(p post) bool { return s.hides(p.Subreddit) })
		found, matched := details(5*time.Second), false
		for i := range page.Items {
			if more, ok := found.posts[page.Items[i].ID]; ok {
				page.Items[i].add(more)
				matched = true
			}
		}
		// The page knows whether another follows; without it, an empty feed is the end.
		if matched {
			page.Next = found.next
		}
		if page.Next == cursor {
			page.Next = ""
		}
		if _, more := searchSlice(search, slice); more && page.Next == "" && (slice > 0 || len(page.Items) > 0) {
			page.Next = "more:" + strconv.Itoa(slice)
		}
		if after == "" && (found.about == nil || !s.hides(found.about.Name)) {
			page.About = found.about
		}
		if s.listingCache != nil {
			s.listingMu.Lock()
			if len(s.listingCache) >= 64 {
				now := time.Now()
				for k, v := range s.listingCache {
					if now.After(v.expires) {
						delete(s.listingCache, k)
					}
				}
				if len(s.listingCache) >= 64 {
					clear(s.listingCache)
				}
			}
			s.listingCache[cacheKey] = cachedListing{page: page, expires: time.Now().Add(30 * time.Second)}
			s.listingMu.Unlock()
		}
		return readResult{page: page}, nil
	})
	select {
	case res := <-resCh:
		out := res.Val.(readResult)
		if out.status != 0 {
			return listingPage{}, out.status, out.problem
		}
		return cloneListing(out.page), 0, ""
	case <-ctx.Done():
		return listingPage{}, 502, "Reddit didn't answer; try again shortly"
	}
}

// markImported names the gallery item of each image and video the account has imported.
func (s *service) markImported(ctx context.Context, a store.Account, posts []post) error {
	// A post saved to two collections is listed twice.
	at := map[string][]*postMedia{}
	keys := []string{}
	for _, p := range posts {
		for i := range p.Media {
			key := importKey(a, p.ID, i)
			at[key] = append(at[key], &p.Media[i])
			p.Media[i].MediaID = 0
			keys = append(keys, key)
		}
	}
	wanted, _ := json.Marshal(keys)
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT source_key, media_id FROM media_ingests JOIN media ON media.id = media_id
			WHERE source_key IN (SELECT value FROM json_each(?)) AND account_id = ? AND deleted_at IS NULL`, string(wanted), a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			var id int64
			if err := rows.Scan(&key, &id); err != nil {
				return err
			}
			for _, m := range at[key] {
				m.MediaID = id
			}
		}
		return rows.Err()
	})
}

// fetchMedia reads one of Redlib's media paths.
func (s *service) fetchMedia(path string) func(context.Context) (io.ReadCloser, error) {
	return func(ctx context.Context) (io.ReadCloser, error) {
		return s.client.Download(ctx, s.client.Base.String()+s.redgifs.path(ctx, path), nil)
	}
}

type mediaQuery struct {
	Path string `json:"-" query:"path"`
}

type thumbQuery struct {
	mediaQuery
	Range string `json:"-" header:"Range"`
}

func (s *service) thumb(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := r.URL.Query().Get("path")
	if !validPath(mediaPath, path) {
		plugin.Problem(w, 400, "Choose a Reddit image or video")
		return
	}
	s.Media.RemoteThumb(w, r, path, s.fetchMedia(path))
}

// filePath is media the viewer shows through Studio, HLS playlists and their parts and subreddits'
// icons included.
var filePath = regexp.MustCompile(`^/(?:hls|style|img|packaged|preview|redgifs|vid)/[^?#]+(?:\?[^#]*)?$`)

// fileTypes are the answers passed on; anything else, such as Redlib's error pages, is not.
var fileTypes = regexp.MustCompile(`^(?:image|video|audio)/|^application/(?:vnd\.apple\.mpegurl|x-mpegurl)`)

type fileRef struct {
	Path  string `json:"-" path:"path"`
	Range string `json:"-" header:"Range"`
}

// file streams one of Redlib's media files, ranges included. A playlist's relative parts resolve
// under the same route.
func (s *service) file(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := "/" + r.PathValue("path")
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	if !validPath(filePath, path) {
		plugin.Problem(w, 400, "Choose a Reddit image or video")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.client.Base.String()+s.redgifs.path(r.Context(), path), nil)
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
		plugin.Problem(w, 502, "Reddit didn't answer; try again shortly")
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
	// An SVG opened on its own runs no script on Studio's origin.
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

// commentSorts are the orders Redlib's post page sorts comments in; best ("confidence") is its own.
var commentSorts = map[string]bool{"": true, "confidence": true, "top": true, "new": true, "controversial": true, "old": true, "qa": true}

type postQuery struct {
	ID        string `json:"-" path:"id"`
	Subreddit string `json:"-" query:"subreddit"`
	Sort      string `json:"-" query:"sort"`
}

type postPage struct {
	Post     *post     `json:"post"`
	Comments []comment `json:"comments"`
}

// post answers one post, as a pasted link names it, with its comments: its own feed on Redlib
// (`/r/<subreddit>/comments/<id>.rss`) and the page beside it, whose comments are threaded, best
// first unless `sort` names another order.
func (s *service) post(ctx context.Context, a store.Account, in postQuery) (postPage, error) {
	if !postID.MatchString(in.ID) || (in.Subreddit != "" && !community.MatchString(in.Subreddit)) {
		return postPage{}, plugin.ToolError{Message: "Choose a Reddit post"}
	}
	if !commentSorts[in.Sort] {
		return postPage{}, plugin.ToolError{Message: "Choose how to sort the comments"}
	}
	shown, comments, err := s.fetchPost(ctx, in.ID, in.Subreddit, in.Sort)
	if err != nil {
		return postPage{}, plugin.Refuse(502, err.Error())
	}
	if shown != nil {
		if err := s.markImported(ctx, a, []post{*shown}); err != nil {
			return postPage{}, err
		}
	}
	return postPage{shown, comments}, nil
}

// fetchPost reads a post and its comments; the post is nil when its feed leaves it out.
func (s *service) fetchPost(ctx context.Context, id, subreddit, sort string) (*post, []comment, error) {
	if subreddit != "" && s.hides(subreddit) {
		return nil, nil, nil
	}
	path := "/comments/" + id
	if subreddit != "" {
		path = "/r/" + subreddit + path
	}
	sorted := path
	if sort != "" {
		sorted += "?sort=" + sort
	}
	detailsCtx, cancelDetails := context.WithCancel(ctx)
	defer cancelDetails()
	details := s.details(detailsCtx, sorted)
	body, err := s.client.Download(ctx, s.client.Base.String()+path+".rss", nil)
	if err != nil {
		cancelDetails()
		slog.Warn("Redlib request failed", "error", err)
		return nil, nil, media.ImportError{Status: 502, Message: "Reddit didn't answer; try again shortly"}
	}
	defer body.Close()
	page, comments, err := readFeed(body)
	if err != nil {
		cancelDetails()
		return nil, nil, media.ImportError{Status: 502, Message: "Reddit answered with a feed Studio can't read"}
	}
	found := details(8 * time.Second)
	if len(found.comments) > 0 {
		comments = found.comments
	}
	for i := range comments {
		comments[i].Metadata = promptIn(comments[i].Body)
	}
	for i := range page.Items {
		if page.Items[i].ID == id {
			if s.hides(page.Items[i].Subreddit) {
				return nil, nil, nil
			}
			if more, ok := found.posts[""]; ok {
				more.comments = len(comments)
				page.Items[i].add(more)
			}
			// When a post shares no prompt in its body, pick up one OP posted in the comments.
			if page.Items[i].Metadata == nil {
				for _, c := range comments {
					if c.OP && c.Metadata != nil && c.Metadata.Prompt != "" {
						page.Items[i].Metadata = c.Metadata
						break
					}
				}
			}
			return &page.Items[i], comments, nil
		}
	}
	return nil, comments, nil
}

// previewPath is Reddit's resized copy of an uploaded image.
var previewPath = regexp.MustCompile(`^/preview/pre/([A-Za-z0-9]+\.(?:png|jpe?g|gif|webp))(?:\?|$)`)

// original is the uploaded image a resized copy was made from, else the path itself.
func original(path string) string {
	if match := previewPath.FindStringSubmatch(path); match != nil {
		return "/img/" + match[1]
	}
	return path
}

type postMetadata struct {
	Metadata *media.AIMetadata `json:"metadata"`
}

// metadata says whether a post's image carries generation metadata (Automatic1111 or ComfyUI), and
// what it says, reading only the head of the file, where PNG writers put it.
func (s *service) metadata(w http.ResponseWriter, r *http.Request, _ store.Account) {
	path := r.URL.Query().Get("path")
	if !validPath(mediaPath, path) {
		plugin.Problem(w, 400, "Choose a Reddit image")
		return
	}
	// Reddit's resized previews lose what the original holds.
	key := original(path)
	if s.metaCache != nil {
		s.metaMu.Lock()
		if hit, ok := s.metaCache[key]; ok {
			s.metaMu.Unlock()
			w.Header().Set("Cache-Control", "private, max-age=86400")
			plugin.JSON(w, 200, postMetadata{hit})
			return
		}
		s.metaMu.Unlock()
	}
	resCh := s.metaFlight.DoChan(key, func() (any, error) {
		if s.metaSem != nil {
			s.metaSem <- struct{}{}
			defer func() { <-s.metaSem }()
		}
		baseCtx := s.Context
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		fctx, cancel := context.WithTimeout(baseCtx, 20*time.Second)
		defer cancel()
		found, err := media.FetchAIMetadata(fctx, s.files, s.client.Base.String()+key)
		if err != nil {
			return nil, err
		}
		if s.metaCache != nil {
			s.metaMu.Lock()
			if len(s.metaCache) >= 512 {
				clear(s.metaCache)
			}
			s.metaCache[key] = found
			s.metaMu.Unlock()
		}
		return found, nil
	})
	var found *media.AIMetadata
	select {
	case res := <-resCh:
		if res.Err != nil {
			slog.Warn("Redlib request failed", "error", res.Err)
			plugin.Problem(w, 502, "Reddit didn't answer; try again shortly")
			return
		}
		found, _ = res.Val.(*media.AIMetadata)
	case <-r.Context().Done():
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	plugin.JSON(w, 200, postMetadata{found})
}

type shareQuery struct {
	Subreddit string `json:"-" query:"subreddit"`
	Code      string `json:"-" query:"code"`
}

type sharedPost struct {
	ID        string `json:"id"`
	Subreddit string `json:"subreddit"`
}

// share resolves a Reddit share link, /r/<subreddit>/s/<code>, to its post: Redlib follows Reddit's
// redirect for it and answers with the post's own address.
func (s *service) share(ctx context.Context, _ store.Account, in shareQuery) (sharedPost, error) {
	if !community.MatchString(in.Subreddit) || !shareCode.MatchString(in.Code) {
		return sharedPost{}, plugin.ToolError{Message: "Choose a Reddit share link"}
	}
	if s.hides(in.Subreddit) {
		return sharedPost{}, plugin.Refuse(404, "Reddit has no post for that share link")
	}
	to, err := s.client.Redirect(ctx, "/r/"+in.Subreddit+"/s/"+in.Code)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		return sharedPost{}, plugin.Refuse(502, "Reddit didn't answer; try again shortly")
	}
	target, _ := url.Parse(to)
	if target == nil {
		target = &url.URL{}
	}
	found := permalink.FindStringSubmatch(target.Path)
	if found == nil || (found[1] == "r" && s.hides(found[2])) {
		return sharedPost{}, plugin.Refuse(404, "Reddit has no post for that share link")
	}
	return sharedPost{found[3], found[2]}, nil
}
