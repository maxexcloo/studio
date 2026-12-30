package reddit

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Redlib's RSS leaves out what only its pages say: scores, comment counts, flags, flair, outbound
// links, video sizes, the true next page, a subreddit's own details and threaded comments. Studio
// reads those from the page beside each feed, and goes without them when the page doesn't answer.

// subredditInfo is a subreddit as Redlib describes it.
type subredditInfo struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon,omitempty"`
	Members     int    `json:"members"`
	// Karma is a user's, whose page says it in place of members.
	Karma int `json:"karma,omitempty"`
}

// extras are a post's details from its page.
type extras struct {
	score         *int
	comments      int
	nsfw, spoiler bool
	flair         string
	link, preview string
	width, height int
	// captions are a gallery's, one per image, on the post's own page alone.
	captions []string
	// media holds images or videos parsed from the HTML page (e.g. crossposts whose RSS omits them).
	media []postMedia
}

type pageDetails struct {
	posts       map[string]extras
	next        string
	about       *subredditInfo
	comments    []comment
	communities []subredditInfo
}

func attr(n *html.Node, name string) string {
	for _, a := range n.Attr {
		if a.Key == name {
			return a.Val
		}
	}
	return ""
}

func hasClass(n *html.Node, class string) bool {
	for each := range strings.FieldsSeq(attr(n, "class")) {
		if each == class {
			return true
		}
	}
	return false
}

// find is the first element under n that matches, n included.
func find(n *html.Node, match func(*html.Node) bool) *html.Node {
	if n == nil {
		return nil
	}
	if n.Type == html.ElementNode && match(n) {
		return n
	}
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		if found := find(child, match); found != nil {
			return found
		}
	}
	return nil
}

func byClass(n *html.Node, class string) *html.Node {
	return find(n, func(n *html.Node) bool { return hasClass(n, class) })
}

func byTag(n *html.Node, tag string) *html.Node {
	return find(n, func(n *html.Node) bool { return n.Data == tag })
}

func byID(n *html.Node, id string) *html.Node {
	return find(n, func(n *html.Node) bool { return attr(n, "id") == id })
}

// nodeText is an element's text, its paragraphs, list items and breaks on lines of their own.
func nodeText(n *html.Node) string {
	if n == nil {
		return ""
	}
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.TextNode {
			b.WriteString(n.Data)
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
		switch n.Data {
		case "p", "pre", "h1", "h2", "h3", "blockquote":
			b.WriteString("\n\n")
		case "br", "li", "tr":
			b.WriteString("\n")
		}
	}
	walk(n)
	return strings.TrimSpace(b.String())
}

// plainText is the text of a post's or comment's HTML.
func plainText(source string) string {
	root, err := html.Parse(strings.NewReader(source))
	if err != nil {
		return ""
	}
	return nodeText(root)
}

// leadingNumber reads the exact count Redlib titles its rounded ones with, such as "17 comments".
func leadingNumber(title string) *int {
	first, _, _ := strings.Cut(strings.TrimSpace(title), " ")
	if n, err := strconv.Atoi(first); err == nil {
		return &n
	}
	return nil
}

func titleNumber(n *html.Node) *int {
	if n == nil {
		return nil
	}
	return leadingNumber(attr(n, "title"))
}

func outbound(raw string) string {
	if link, err := url.Parse(raw); err == nil && (link.Scheme == "http" || link.Scheme == "https") && link.Host != "" && len(raw) <= 2048 {
		return raw
	}
	return ""
}

func readExtras(n *html.Node) extras {
	e := extras{score: titleNumber(byClass(n, "post_score")), nsfw: byClass(n, "nsfw") != nil,
		spoiler: byClass(n, "spoiler") != nil, flair: nodeText(byClass(n, "post_flair"))}
	if count := titleNumber(byClass(n, "post_comments")); count != nil {
		e.comments = *count
	}
	if video := byClass(n, "post_media_video"); video != nil {
		e.width, _ = strconv.Atoi(attr(video, "width"))
		e.height, _ = strconv.Atoi(attr(video, "height"))
		if src := byTag(video, "source"); src != nil {
			if p := sitePath(attr(src, "src")); p != "" {
				still := sitePath(attr(video, "poster"))
				if still == "" {
					still = p
				}
				m := shown("video", p, still)
				m.Width, m.Height = e.width, e.height
				e.media = append(e.media, m)
			}
		}
	}
	if gallery := byClass(n, "gallery"); gallery != nil {
		for figure := gallery.FirstChild; figure != nil; figure = figure.NextSibling {
			if figure.Type == html.ElementNode && figure.Data == "figure" {
				caption := nodeText(byTag(byTag(figure, "figcaption"), "p"))
				e.captions = append(e.captions, caption)
				var imgPath string
				if anchor := byTag(figure, "a"); anchor != nil {
					imgPath = sitePath(attr(anchor, "href"))
				}
				if imgPath == "" {
					if img := byTag(figure, "img"); img != nil {
						imgPath = sitePath(attr(img, "src"))
					}
				}
				if imgPath != "" {
					m := shown("image", imgPath, imgPath)
					m.Caption = caption
					e.media = append(e.media, m)
				}
			}
		}
	}
	if len(e.media) == 0 {
		if imgWrap := byClass(n, "post_media_image"); imgWrap != nil {
			imgPath := sitePath(attr(imgWrap, "href"))
			if imgPath == "" {
				if img := byTag(imgWrap, "img"); img != nil {
					imgPath = sitePath(attr(img, "src"))
				} else {
					imgPath = sitePath(attr(imgWrap, "src"))
				}
			}
			if imgPath != "" {
				e.media = append(e.media, shown("image", imgPath, imgPath))
			}
		}
	}
	if link := byID(n, "post_url"); link != nil {
		e.link = outbound(attr(link, "href"))
	}
	if thumbnail := byClass(n, "post_thumbnail"); thumbnail != nil {
		e.link = outbound(attr(thumbnail, "href"))
		if image := byTag(thumbnail, "img"); image != nil {
			e.preview = sitePath(attr(image, "src"))
		}
	}
	return e
}

func inner(n *html.Node) string {
	var b strings.Builder
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		_ = html.Render(&b, child)
	}
	return b.String()
}

func readComment(n *html.Node, depth int) (comment, bool) {
	author, body := byClass(n, "comment_author"), byClass(n, "comment_body")
	if author == nil || body == nil {
		return comment{}, false
	}
	c := comment{Author: strings.TrimPrefix(nodeText(author), "u/"), Body: inner(body), Depth: depth,
		OP: hasClass(author, "op"), Score: titleNumber(byClass(n, "comment_score"))}
	if at := byClass(n, "created"); at != nil {
		if posted, err := time.Parse("Jan 2 2006, 15:04:05 MST", attr(at, "title")); err == nil {
			c.Created = posted.Unix()
		}
	}
	return c, true
}

// userComment is the post a link on a user's page of comments names: /r/<sub>/comments/<id>/….
var userComment = regexp.MustCompile(`^/r/([A-Za-z0-9_-]{1,40})/comments/([a-z0-9]{1,16})/`)

// readUserComment reads one comment on a user's page of comments, with the post it answers.
func readUserComment(n *html.Node) (comment, bool) {
	link, body := byClass(n, "comment_link"), byClass(n, "comment_body")
	if link == nil || body == nil {
		return comment{}, false
	}
	found := userComment.FindStringSubmatch(attr(link, "href"))
	if found == nil {
		return comment{}, false
	}
	text := inner(body)
	// Its body sits in a paragraph, which a parser closes before the block of text it holds.
	for next := body.NextSibling; strings.TrimSpace(text) == "" && next != nil; next = next.NextSibling {
		if next.Type == html.ElementNode && hasClass(next, "md") {
			var b strings.Builder
			_ = html.Render(&b, next)
			text = b.String()
		}
	}
	c := comment{Body: text, Score: titleNumber(byClass(n, "comment_score")),
		Post: &commentedPost{ID: found[2], Subreddit: found[1], Title: nodeText(link)}}
	if at := byClass(n, "created"); at != nil {
		if posted, err := time.Parse("Jan 2 2006, 15:04:05 MST", attr(at, "title")); err == nil {
			c.Created = posted.Unix()
		}
	}
	return c, true
}

// snoovatar is a Reddit avatar's resized copy, which Reddit refuses through Redlib; the original
// under /img answers.
var snoovatar = regexp.MustCompile(`^/preview/pre/(snoovatar/[^?#]+)`)

// iconPath is a subreddit's or user's icon through Studio, or empty.
func iconPath(n *html.Node) string {
	if n == nil {
		return ""
	}
	src := attr(n, "src")
	if match := snoovatar.FindStringSubmatch(src); match != nil {
		src = "/img/" + match[1]
	}
	if validPath(filePath, src) {
		return "/api/plugins/reddit/file" + src
	}
	return ""
}

func readPage(body io.Reader) (pageDetails, error) {
	page := pageDetails{posts: map[string]extras{}}
	root, err := html.Parse(body)
	if err != nil {
		return page, err
	}
	var walk func(n *html.Node, depth int)
	walk = func(n *html.Node, depth int) {
		if n.Type == html.ElementNode {
			switch {
			case n.Data == "div" && hasClass(n, "post"):
				// A post's own page leaves out its ID.
				page.posts[attr(n, "id")] = readExtras(n)
				return
			case n.Data == "div" && hasClass(n, "user-comment"):
				if c, ok := readUserComment(n); ok {
					page.comments = append(page.comments, c)
				}
				return
			case n.Data == "div" && hasClass(n, "comment"):
				if c, ok := readComment(n, depth); ok {
					page.comments = append(page.comments, c)
				}
				if replies := byClass(n, "replies"); replies != nil {
					walk(replies, depth+1)
				}
				return
			case attr(n, "accesskey") == "N":
				if link, err := url.Parse(attr(n, "href")); err == nil && afterID.MatchString(link.Query().Get("after")) {
					page.next = link.Query().Get("after")
				}
			case attr(n, "id") == "sub_meta":
				page.about = &subredditInfo{Name: strings.TrimPrefix(nodeText(byID(n, "sub_name")), "r/"),
					Description: nodeText(byID(n, "sub_description")), Icon: iconPath(byID(n, "sub_icon"))}
				if details := byID(n, "sub_details"); details != nil {
					members := find(details, func(n *html.Node) bool { return n.Data == "div" && attr(n, "title") != "" })
					if count := titleNumber(members); count != nil {
						page.about.Members = *count
					}
				}
				return
			case attr(n, "id") == "user" && hasClass(n, "panel"):
				page.about = &subredditInfo{Name: strings.TrimPrefix(nodeText(byID(n, "user_name")), "u/"),
					Description: nodeText(byID(n, "user_description")), Icon: iconPath(byID(n, "user_icon"))}
				// Its details are two labels, then karma and the date it began.
				if details := byID(n, "user_details"); details != nil {
					karma := find(details, func(c *html.Node) bool { return c != details && c.Data == "div" })
					if karma != nil {
						page.about.Karma, _ = strconv.Atoi(strings.ReplaceAll(nodeText(karma), ",", ""))
					}
				}
				return
			case n.Data == "a" && hasClass(n, "search_subreddit"):
				name, ok := strings.CutPrefix(nodeText(byClass(n, "search_subreddit_name")), "r/")
				if !ok {
					return
				}
				found := subredditInfo{Name: name, Description: nodeText(byClass(n, "search_subreddit_description")), Icon: iconPath(byTag(n, "img"))}
				if members := titleNumber(byClass(n, "search_subreddit_members")); members != nil {
					found.Members = *members
				}
				page.communities = append(page.communities, found)
				return
			}
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child, depth)
		}
	}
	walk(root, 0)
	return page, nil
}

func (s *service) fetchPage(ctx context.Context, path string) (pageDetails, error) {
	body, err := s.client.Download(ctx, s.client.Base.String()+path, nil)
	if err != nil {
		return pageDetails{}, err
	}
	defer body.Close()
	return readPage(body)
}

// details starts reading the page beside a feed; the answer is empty when it doesn't arrive within wait.
func (s *service) details(ctx context.Context, path string) func(time.Duration) pageDetails {
	done := make(chan pageDetails, 1)
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		page, err := s.fetchPage(ctx, path)
		if err != nil {
			slog.Warn("Redlib page failed; showing its feed alone", "error", err)
		}
		done <- page
	}()
	return func(wait time.Duration) pageDetails {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case page := <-done:
			return page
		case <-timer.C:
			return pageDetails{}
		case <-ctx.Done():
			return pageDetails{}
		}
	}
}

// add fills in what a post's page says about it.
func (p *post) add(e extras) {
	p.Score, p.Comments, p.NSFW, p.Spoiler, p.Flair, p.Link = e.score, e.comments, e.nsfw, e.spoiler, e.flair, e.link
	if len(p.Media) == 0 && len(e.media) > 0 {
		p.Media = e.media
	}
	if len(p.Media) == 0 && e.preview != "" {
		p.Preview = thumbURL(e.preview)
	}
	if len(p.Media) == 1 && e.width > 0 && e.height > 0 {
		p.Media[0].Width, p.Media[0].Height = e.width, e.height
	}
	if len(e.captions) == len(p.Media) {
		for i := range p.Media {
			p.Media[i].Caption = e.captions[i]
		}
	}
}

type subredditRef struct {
	Name string `json:"-" path:"name"`
}

type subredditStanding struct {
	Status string `json:"status"`
}

// status says whether a subreddit still lists, as Redlib's page for it says: its wall stands before
// a quarantined or gated one and its error page names a banned or private one. Anything else reads
// unknown.
func (s *service) status(w http.ResponseWriter, r *http.Request, _ accounts.Account) {
	name := strings.ToLower(r.PathValue("name"))
	if !subredditName.MatchString(name) {
		plugin.Problem(w, 400, "Choose a subreddit")
		return
	}
	if s.hides(name) {
		plugin.Problem(w, 404, "That subreddit isn't available")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	status := "unknown"
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, s.client.Base.String()+"/r/"+name+"?limit=1", nil)
	res, err := s.files.Do(req)
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
	} else {
		defer res.Body.Close()
		if root, err := html.Parse(io.LimitReader(res.Body, 2<<20)); err == nil && res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests {
			status = subredditStatus(root, name)
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=900")
	plugin.JSON(w, 200, subredditStanding{status})
}

func subredditStatus(root *html.Node, name string) string {
	if byID(root, "wall") != nil {
		return "restricted"
	}
	if block := byID(root, "error"); block != nil {
		// Redlib answers 404 with the same error block for a banned and a private subreddit, so
		// only its sentence tells them apart.
		switch strings.ToLower(strings.Join(strings.Fields(nodeText(byTag(block, "h1"))), " ")) {
		case "r/" + name + " has been banned from reddit":
			return "banned"
		case "r/" + name + " is a private community":
			return "private"
		}
		return "unknown"
	}
	if strings.EqualFold(nodeText(byID(root, "sub_name")), "r/"+name) {
		return "available"
	}
	return "unknown"
}

type subredditList struct {
	Items []subredditInfo `json:"items"`
}

// subreddits suggests subreddits matching a few typed letters.
func (s *service) subreddits(ctx context.Context, q string) (subredditList, error) {
	q = strings.TrimSpace(q)
	q = strings.TrimPrefix(strings.TrimPrefix(q, "/"), "r/")
	if q == "" || len(q) > 100 {
		return subredditList{}, plugin.ToolError{Message: "Type part of a subreddit's name"}
	}
	page, err := s.fetchPage(ctx, "/search?"+url.Values{"q": {q}, "type": {"communities"}}.Encode())
	if err != nil {
		slog.Warn("Redlib request failed", "error", err)
		return subredditList{}, plugin.Refuse(502, "Reddit didn't answer; try again shortly")
	}
	items := slices.DeleteFunc(page.communities, func(c subredditInfo) bool { return s.hides(c.Name) })
	if items == nil {
		items = []subredditInfo{}
	}
	return subredditList{items}, nil
}

type subredditQuery struct {
	Q string `json:"-" query:"q"`
}

// subredditsRoute answers subreddits for the browser to keep for an hour.
func (s *service) subredditsRoute(w http.ResponseWriter, r *http.Request, _ accounts.Account) {
	found, err := s.subreddits(r.Context(), r.URL.Query().Get("q"))
	if plugin.Respond(w, err, "") {
		w.Header().Set("Cache-Control", "private, max-age=3600")
		plugin.JSON(w, 200, found)
	}
}

// promptIn is the generation prompt a post's or comment's HTML shares, if any.
func promptIn(source string) *media.AIMetadata {
	if meta, ok := media.ReadAIText(plainText(source)); ok {
		return &meta
	}
	return nil
}
