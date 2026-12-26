package reddit

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	maxLook       = 6
	maxLookBytes  = 2 << 20
	maxLookSource = 32 << 20
	lookTimeout   = 20 * time.Second
)

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"reddit": {Title: "Reddit", Call: s.readTool, InputSchema: plugin.Schema(`
"action":{"enum":["listing","post","comments","subreddits","feeds","liked","hidden"],"description":"listing lists a page of posts; post reads one with its comments; comments lists a user's comments with the posts they answer; subreddits finds subreddits by name; feeds lists the user's feeds; liked the liked posts, each by its collection, and the subreddits and users followed; hidden what the user hid."},
"path":{"type":"string","description":"listing: the page, such as /r/pics, /r/pics/top?t=week, /r/a+b/new, /u/someone or /search?q=words."},
"after":{"type":"string","description":"listing and comments: the next of the previous page."},
"user":{"type":"string","description":"comments: the user's name, without u/."},
"id":{"type":"string","description":"post: the post's ID."},
"subreddit":{"type":"string","description":"post: its subreddit, where known."},
"sort":{"enum":["confidence","top","new","controversial","old","qa"],"description":"post: the comments' order; best (confidence) when left out."},
"query":{"type":"string","description":"subreddits: part of a name."},
"list":{"type":"string","description":"liked: only this collection; Liked holds those in none."}`, `"action"`),
			Description: "Browse Reddit: list a subreddit's, user's, feed's or search's posts, read a post with its comments, list a user's comments, find subreddits, and list the user's feeds, liked posts and what they follow. A post's media are numbered from 0 in order."},
		"reddit_look": {Title: "Look at Reddit Posts", ReturnsImages: true, Call: s.lookTool, InputSchema: plugin.Schema(`
"id":{"type":"string","description":"One Reddit post ID to look at."},
"subreddit":{"type":"string","description":"The post's subreddit, where known (with id)."},
"indices":{"type":"array","items":{"type":"integer","minimum":0},"maxItems":6,"description":"Which of post id's media to look at, from 0; up to the first six when left out."},
"ids":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":6,"description":"Up to six Reddit post IDs to look at (first media item of each)."}`, ""),
			Description: "Look at up to six images or video previews from a Reddit post (or the first media item of up to six posts) alongside titles, prompts, text and captions."},
		"reddit_save": {Title: "Like & Import From Reddit", Mutates: true, Call: s.saveTool, InputSchema: plugin.Schema(`
"action":{"enum":["like","unlike","follow","unfollow","rename_collection","delete_collection","save_feeds","import","hide","unhide"],"description":"like likes a post, in collection list where given; unlike takes it out of Liked and every collection, or only out of list, where it stays liked; follow or unfollow a subreddit or user; hide (Dislike) keeps a post, subreddit or user out of the user's listings, and unhide brings it back; rename_collection moves a collection's posts to name; delete_collection removes a collection, whose posts stay liked; save_feeds replaces the user's feeds; import saves one image or video of a post (by index) or all of its media (when index is left out) to the gallery."},
"kind":{"enum":["post","subreddit","user"],"description":"follow, unfollow, hide and unhide: what id names."},
"id":{"type":"string","description":"The post's ID, or the subreddit or user's name."},
"subreddit":{"type":"string","description":"like and import: the post's subreddit, where known."},
"list":{"type":"string","description":"The collection; unlike: every collection when left out."},
"name":{"type":"string","description":"rename_collection: the new name; hide: what the Hidden list calls it, id when left out."},
"index":{"type":"integer","minimum":0,"description":"import: which of the post's media, from 0; leave out to import all of its media."},
"feeds":{"type":"array","maxItems":100,"description":"save_feeds: every feed, in order, as feeds lists them with the changes made; one left out is deleted.","items":{"type":"object","additionalProperties":false,"properties":{
"id":{"type":"string","description":"Lowercase letters, digits, - and _."},
"name":{"type":"string"},
"subreddits":{"type":"array","items":{"type":"string"},"maxItems":100},
"user":{"type":"string","description":"Instead of subreddits: one user's posts."}},"required":["id","name"]}}`, `"action"`),
			Description: "Like Reddit posts, follow or hide subreddits and users, hide posts, sort liked posts into collections, rename or delete a collection, change the user's feeds, or import a post's images and videos into the gallery (one by index, or all when index is left out)."},
	}
}

// toolPost is a post as a tool lists it.
type toolPost struct {
	ID        string      `json:"id"`
	Title     string      `json:"title"`
	Author    string      `json:"author,omitempty"`
	Subreddit string      `json:"subreddit"`
	Created   int64       `json:"created,omitempty"`
	Score     *int        `json:"score,omitempty"`
	Comments  int         `json:"comments,omitempty"`
	Flair     string      `json:"flair,omitempty"`
	NSFW      bool        `json:"nsfw,omitempty"`
	Link      string      `json:"link,omitempty"`
	Text      string      `json:"text,omitempty"`
	Prompt    string      `json:"prompt,omitempty"`
	Media     []toolMedia `json:"media,omitempty"`
}

type toolMedia struct {
	Kind    string `json:"kind"`
	Caption string `json:"caption,omitempty"`
	// MediaID is the gallery item, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
}

func shortPost(p post, text int) toolPost {
	out := toolPost{ID: p.ID, Title: p.Title, Author: p.Author, Subreddit: p.Subreddit, Created: p.Created, Score: p.Score,
		Comments: p.Comments, Flair: p.Flair, NSFW: p.NSFW, Link: p.Link, Text: radiance.Truncate(plainText(p.Text), text)}
	if p.Metadata != nil {
		out.Prompt = radiance.Truncate(p.Metadata.Prompt, 500)
	}
	for _, m := range p.Media {
		out.Media = append(out.Media, toolMedia{Kind: m.Kind, Caption: m.Caption, MediaID: m.MediaID})
	}
	return out
}

func (s *service) readTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action    string `json:"action"`
		Path      string `json:"path"`
		After     string `json:"after"`
		ID        string `json:"id"`
		Subreddit string `json:"subreddit"`
		Sort      string `json:"sort"`
		User      string `json:"user"`
		Query     string `json:"query"`
		List      string `json:"list"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "listing":
		page, err := plugin.InvokeAs[listingPage](ctx, s.listing, a, http.MethodGet, "/?"+url.Values{"path": {args.Path}, "after": {args.After}}.Encode(), nil, nil)
		if err != nil {
			return nil, err
		}
		items := []toolPost{}
		for _, p := range page.Items {
			items = append(items, shortPost(p, 200))
		}
		return map[string]any{"items": items, "next": page.Next}, nil
	case "post":
		shown, err := plugin.InvokeAs[struct {
			Post     *post
			Comments []comment
		}](ctx, s.post, a, http.MethodGet, "/?"+url.Values{"subreddit": {args.Subreddit}, "sort": {args.Sort}}.Encode(), map[string]string{"id": args.ID}, nil)
		if err != nil {
			return nil, err
		}
		if shown.Post == nil {
			return nil, plugin.ToolError{Message: "That Reddit post isn't available"}
		}
		comments := shown.Comments[:min(len(shown.Comments), 30)]
		for i := range comments {
			comments[i].Body = radiance.Truncate(plainText(comments[i].Body), 500)
		}
		return map[string]any{"post": shortPost(*shown.Post, 3000), "comments": comments}, nil
	case "comments":
		page, err := plugin.InvokeAs[struct {
			Items []comment
			Next  string
		}](ctx, s.userComments, a, http.MethodGet, "/?"+url.Values{"after": {args.After}}.Encode(), map[string]string{"name": args.User}, nil)
		if err != nil {
			return nil, err
		}
		for i := range page.Items {
			page.Items[i].Body = radiance.Truncate(plainText(page.Items[i].Body), 500)
		}
		return map[string]any{"items": page.Items, "next": page.Next}, nil
	case "subreddits":
		return plugin.Invoke(ctx, s.subreddits, a, http.MethodGet, "/?"+url.Values{"q": {args.Query}}.Encode(), nil, nil)
	case "feeds":
		return plugin.Invoke(ctx, s.listFeeds, a, http.MethodGet, "/", nil, nil)
	case "hidden":
		return plugin.Invoke(ctx, s.hiding.ListHandler, a, http.MethodGet, "/", nil, nil)
	case "liked":
		saved, err := plugin.InvokeAs[struct{ Items []bookmark }](ctx, s.bookmarks, a, http.MethodGet, "/?"+url.Values{"list": {args.List}}.Encode(), nil, nil)
		if err != nil {
			return nil, err
		}
		type toolBookmark struct {
			List string    `json:"list,omitempty"`
			Kind string    `json:"kind"`
			ID   string    `json:"id"`
			Post *toolPost `json:"post,omitempty"`
		}
		items := []toolBookmark{}
		for _, b := range saved.Items {
			item := toolBookmark{Kind: b.Kind, ID: b.ID}
			if b.Kind == "post" {
				item.List = b.List
			}
			if b.Post != nil {
				shown := shortPost(*b.Post, 200)
				item.Post = &shown
			}
			items = append(items, item)
		}
		return map[string]any{"items": items}, nil
	}
	return nil, plugin.Choose([]string{"listing", "post", "comments", "subreddits", "feeds", "liked", "hidden"})
}

func (s *service) saveTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action    string `json:"action"`
		Kind      string `json:"kind"`
		ID        string `json:"id"`
		Subreddit string `json:"subreddit"`
		List      string `json:"list"`
		Name      string `json:"name"`
		Index     *int   `json:"index"`
		Feeds     []feed `json:"feeds"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	collection := "/?" + url.Values{"list": {args.List}}.Encode()
	liked, place := map[string]string{"kind": "post", "id": args.ID}, map[string]string{"kind": args.Kind, "id": args.ID}
	switch args.Action {
	case "like":
		// A liked post keeps what it showed, as the screens keep it, so it lists without asking Reddit.
		shown, err := s.findPost(ctx, args.ID, args.Subreddit)
		if err != nil {
			return nil, err
		}
		body := map[string]any{"post": shown}
		if shown.Metadata != nil && shown.Metadata.Prompt != "" {
			body["prompt"] = shown.Metadata.Prompt
		}
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodPut, collection, liked, body)
	case "unlike":
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodDelete, collection, liked, nil)
	case "follow":
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodPut, "/", place, nil)
	case "unfollow":
		return plugin.Invoke(ctx, s.bookmarks, a, http.MethodDelete, "/", place, nil)
	case "hide":
		hidden := map[string]string{"kind": args.Kind, "key": args.ID}
		body := plugin.Hide{Name: cmp.Or(args.Name, args.ID)}
		if args.Kind == "post" {
			if shown, err := s.findPost(ctx, args.ID, args.Subreddit); err == nil && shown.Metadata != nil {
				body.Prompt = shown.Metadata.Prompt
			}
		}
		return plugin.Invoke(ctx, s.changeHide, a, http.MethodPut, "/", hidden, body)
	case "unhide":
		return plugin.Invoke(ctx, s.changeHide, a, http.MethodDelete, "/", map[string]string{"kind": args.Kind, "key": args.ID}, nil)
	case "rename_collection":
		return plugin.Invoke(ctx, s.renameCollection, a, http.MethodPut, "/", map[string]string{"name": args.List}, map[string]string{"name": args.Name})
	case "delete_collection":
		return plugin.Invoke(ctx, s.deleteCollection, a, http.MethodDelete, "/", map[string]string{"name": args.List}, nil)
	case "save_feeds":
		if args.Feeds == nil {
			args.Feeds = []feed{}
		}
		return plugin.Invoke(ctx, s.saveFeeds, a, http.MethodPut, "/", nil, map[string]any{"feeds": args.Feeds})
	case "import":
		if args.Index != nil {
			return plugin.Invoke(ctx, s.importMedia, a, http.MethodPost, "/", map[string]string{"id": args.ID},
				map[string]any{"index": *args.Index, "subreddit": args.Subreddit})
		}
		return s.importWholePost(ctx, a, args.ID, args.Subreddit)
	}
	return nil, plugin.Choose([]string{"like", "unlike", "follow", "unfollow", "rename_collection", "delete_collection", "save_feeds", "import", "hide", "unhide"})
}

func (s *service) importWholePost(ctx context.Context, a store.Account, id, subreddit string) (any, error) {
	shown, err := s.findPost(ctx, id, subreddit)
	if err != nil {
		return nil, err
	}
	if len(shown.Media) == 0 {
		return nil, plugin.ToolError{Message: "That Reddit post has no images or videos"}
	}
	if len(shown.Media) == 1 {
		return plugin.Invoke(ctx, s.importMedia, a, http.MethodPost, "/", map[string]string{"id": id},
			map[string]any{"index": 0, "subreddit": subreddit})
	}
	items := make([]store.Media, 0, len(shown.Media))
	var failed error
	for index, each := range shown.Media {
		item, err := s.ingest(ctx, a, *shown, index, each)
		if err != nil {
			failed = err
			continue
		}
		items = append(items, item)
	}
	if len(items) == 0 && failed != nil {
		if refused, ok := errors.AsType[media.ImportError](failed); ok {
			return nil, plugin.ToolError{Message: refused.Message}
		}
		return nil, failed
	}
	result := map[string]any{"items": items}
	if missing := len(shown.Media) - len(items); missing > 0 {
		result["failed"] = fmt.Sprintf("%d of the post's %d images and videos couldn't be imported", missing, len(shown.Media))
	}
	return result, nil
}

type lookPost struct {
	ID         string      `json:"id"`
	Subreddit  string      `json:"subreddit,omitempty"`
	Title      string      `json:"title,omitempty"`
	Author     string      `json:"author,omitempty"`
	Prompt     string      `json:"prompt,omitempty"`
	Text       string      `json:"text,omitempty"`
	MediaCount int         `json:"mediaCount"`
	Media      []lookMedia `json:"media,omitempty"`
	Error      string      `json:"error,omitempty"`
}

type lookMedia struct {
	Index   int    `json:"index"`
	Kind    string `json:"kind"`
	Caption string `json:"caption,omitempty"`
	MediaID int64  `json:"mediaId,omitempty"`
	Image   string `json:"image,omitempty"`
}

func (s *service) lookTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID        string   `json:"id"`
		Subreddit string   `json:"subreddit"`
		Indices   []int    `json:"indices"`
		IDs       []string `json:"ids"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if (args.ID == "") == (len(args.IDs) == 0) {
		return nil, plugin.ToolError{Message: "Pass either id for one post or ids for up to six posts"}
	}
	if len(args.IDs) > 0 {
		if len(args.Indices) > 0 {
			return nil, plugin.ToolError{Message: "Use indices with a single post id"}
		}
		return s.lookPosts(ctx, a, args.IDs)
	}
	shown, err := s.findPost(ctx, args.ID, args.Subreddit)
	if err != nil {
		return nil, err
	}
	posts := []post{*shown}
	if err := s.markImported(ctx, a, posts); err != nil {
		return nil, err
	}
	p := posts[0]
	var chosen []int
	if len(args.Indices) > 0 {
		seen := map[int]bool{}
		for _, idx := range args.Indices {
			if idx < 0 || idx >= len(p.Media) {
				return nil, plugin.ToolError{Message: "Choose valid media indices for this post"}
			}
			if !seen[idx] {
				seen[idx] = true
				chosen = append(chosen, idx)
			}
		}
		if len(chosen) > maxLook {
			return nil, plugin.ToolError{Message: "Choose at most six media items"}
		}
	} else {
		for i := range min(len(p.Media), maxLook) {
			chosen = append(chosen, i)
		}
	}
	mediaRecords := make([]lookMedia, len(chosen))
	thumbs := make([][]byte, len(chosen))
	var wg sync.WaitGroup
	places := make(chan struct{}, 3)
	for i, idx := range chosen {
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			m := p.Media[idx]
			entry := lookMedia{Index: idx, Kind: m.Kind, Caption: m.Caption, MediaID: m.MediaID}
			data, err := s.lookThumb(ctx, cmp.Or(m.still, m.Path))
			switch {
			case errors.Is(err, media.ErrLargeThumbnail):
				entry.Image = "too large to show"
			case err != nil:
				entry.Image = "unavailable"
			default:
				thumbs[i] = data
			}
			mediaRecords[i] = entry
		})
	}
	wg.Wait()

	images := make([]plugin.Image, 0, len(chosen))
	for _, data := range thumbs {
		if len(data) > 0 {
			images = append(images, plugin.Image{MIME: "image/webp", Data: data})
		}
	}
	record := makeLookPost(p, 1000, mediaRecords)
	return plugin.Images{Value: map[string]any{"posts": []lookPost{record}}, Images: images}, nil
}

func (s *service) lookPosts(ctx context.Context, a store.Account, rawIDs []string) (any, error) {
	seen := map[string]bool{}
	ids := make([]string, 0, len(rawIDs))
	for _, id := range rawIDs {
		if !postID.MatchString(id) {
			return nil, plugin.ToolError{Message: "Choose valid Reddit post IDs"}
		}
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	if len(ids) > maxLook {
		return nil, plugin.ToolError{Message: "Choose one to six Reddit post IDs"}
	}
	found := make([]*post, len(ids))
	errs := make([]error, len(ids))
	var wg sync.WaitGroup
	places := make(chan struct{}, 3)
	for i, id := range ids {
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			found[i], errs[i] = s.findPost(ctx, id, "")
		})
	}
	wg.Wait()

	loaded := make([]post, 0, len(ids))
	loadedAt := make([]int, 0, len(ids))
	for i, p := range found {
		if p != nil {
			loaded = append(loaded, *p)
			loadedAt = append(loadedAt, i)
		}
	}
	if len(loaded) == 0 {
		return nil, plugin.ToolError{Message: "No matching Reddit posts available"}
	}
	if err := s.markImported(ctx, a, loaded); err != nil {
		return nil, err
	}
	for j, idx := range loadedAt {
		p := loaded[j]
		found[idx] = &p
	}

	records := make([]lookPost, len(ids))
	thumbs := make([][]byte, len(ids))
	for i, id := range ids {
		p := found[i]
		if p == nil {
			msg := "That Reddit post isn't available"
			if refused, ok := errors.AsType[plugin.ToolError](errs[i]); ok {
				msg = refused.Message
			}
			records[i] = lookPost{ID: id, Error: msg}
			continue
		}
		if len(p.Media) == 0 {
			records[i] = makeLookPost(*p, 300, nil)
			continue
		}
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			m := p.Media[0]
			entry := lookMedia{Index: 0, Kind: m.Kind, Caption: m.Caption, MediaID: m.MediaID}
			data, err := s.lookThumb(ctx, cmp.Or(m.still, m.Path))
			switch {
			case errors.Is(err, media.ErrLargeThumbnail):
				entry.Image = "too large to show"
			case err != nil:
				entry.Image = "unavailable"
			default:
				thumbs[i] = data
			}
			records[i] = makeLookPost(*p, 300, []lookMedia{entry})
		})
	}
	wg.Wait()

	images := make([]plugin.Image, 0, len(ids))
	for _, data := range thumbs {
		if len(data) > 0 {
			images = append(images, plugin.Image{MIME: "image/webp", Data: data})
		}
	}
	return plugin.Images{Value: map[string]any{"posts": records}, Images: images}, nil
}

func makeLookPost(p post, textLimit int, mediaRecords []lookMedia) lookPost {
	out := lookPost{
		ID:         p.ID,
		Subreddit:  p.Subreddit,
		Title:      p.Title,
		Author:     p.Author,
		Text:       radiance.Truncate(plainText(p.Text), textLimit),
		MediaCount: len(p.Media),
		Media:      mediaRecords,
	}
	if p.Metadata != nil {
		out.Prompt = radiance.Truncate(p.Metadata.Prompt, 500)
	}
	return out
}

// lookThumb fetches a safe resized WebP preview for a Redlib media path within a bounded timeout
// and byte limit.
func (s *service) lookThumb(ctx context.Context, path string) ([]byte, error) {
	if !validPath(mediaPath, path) {
		return nil, errors.New("invalid Reddit media path")
	}
	fetchCtx, cancel := context.WithTimeout(ctx, lookTimeout)
	defer cancel()
	fetch := func(ctx context.Context) (io.ReadCloser, error) {
		body, err := s.fetchMedia(path)(ctx)
		if err != nil {
			return nil, err
		}
		return struct {
			io.Reader
			io.Closer
		}{io.LimitReader(body, maxLookSource), body}, nil
	}
	return s.Media.RemoteThumbData(fetchCtx, path, fetch, maxLookBytes)
}

// findPost reads the post a tool names, as Studio shows it.
func (s *service) findPost(ctx context.Context, id, subreddit string) (*post, error) {
	if !postID.MatchString(id) || (subreddit != "" && !community.MatchString(subreddit)) {
		return nil, plugin.ToolError{Message: "Choose a Reddit post"}
	}
	shown, _, err := s.fetchPost(ctx, id, subreddit, "")
	if err != nil {
		return nil, plugin.ToolError{Message: err.Error()}
	}
	if shown == nil {
		return nil, plugin.ToolError{Message: "That Reddit post isn't available"}
	}
	return shown, nil
}
