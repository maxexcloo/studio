package civitai

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// comment is one comment on a model, image or video, a reply set in under what it answers.
type comment struct {
	Author  string `json:"author"`
	Body    string `json:"body"`
	Created int64  `json:"created"`
	Depth   int    `json:"depth"`
	Likes   int    `json:"likes,omitempty"`
}

// commentPage is a run of comments, newest thread first, and where the next run starts.
type commentPage struct {
	Items  []comment `json:"items"`
	Cursor string    `json:"cursor,omitempty"`
}

// section is Civitai's reply for a page of comments: each one once, the top ones in order, and
// the replies it opened under each.
type section struct {
	Comments []struct {
		ID            int64
		Deleted       bool
		Hidden        bool
		Depth         int
		Content       string
		CreatedAt     string
		ReactionCount int
		User          *struct{ Username string }
	}
	RootIDs  []int64 `json:"rootIds"`
	Children map[string]struct {
		IDs []int64 `json:"ids"`
	}
	NextCursor string
}

// commentKinds are Civitai's names for what Studio shows comments on; a video is an image there.
var commentKinds = map[string]string{"model": "model", "media": "image"}

// commentKey is the key Civitai's comments are read with: the account's own where it has
// connected one, else Studio's. Civitai answers no comments without one.
func (s *service) commentKey(ctx context.Context, account int64) (string, error) {
	var sealed []byte
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT sealed FROM civitai_accounts WHERE account_id=?", account).Scan(&sealed)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return s.key, nil
	}
	if err != nil {
		return "", err
	}
	aead, err := s.sealer()
	if err != nil {
		return "", err
	}
	key, err := aead.Open(nil, nil, sealed, []byte(strconv.FormatInt(account, 10)))
	return string(key), err
}

// comments lists a model's, image's or video's comments, read-only. With no key to ask with, or
// where Civitai turns the request down, there are none to show.
func (s *service) comments(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := commentKinds[r.URL.Query().Get("kind")]
	id, err := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
	if kind == "" || err != nil || id <= 0 {
		plugin.Problem(w, 400, "Choose a Civitai model, image or video")
		return
	}
	if !a.Access.Features["uncensoredModels"] {
		switch kind {
		case "model":
			var m model
			if err := s.get(r.Context(), "/models/"+strconv.FormatInt(id, 10), &m); err != nil {
				if notFound(err) {
					plugin.Problem(w, 404, "Civitai model not found")
				} else {
					failed(w, err, "Could not load the Civitai model")
				}
				return
			}
			if m.ID != id || m.NSFW {
				plugin.Problem(w, 404, "Civitai model not found")
				return
			}
		case "image":
			items, err := s.readMedia(r.Context(), url.Values{"imageId": {strconv.FormatInt(id, 10)}, "limit": {"1"}}, safeLevels)
			if err != nil {
				if notFound(err) {
					plugin.Problem(w, 404, "Civitai media not found")
				} else {
					failed(w, err, "Could not load Civitai media")
				}
				return
			}
			if !slices.ContainsFunc(items.Items, func(record item) bool { return record.ID == id }) {
				plugin.Problem(w, 404, "Civitai media not found")
				return
			}
		}
	}
	page := commentPage{Items: []comment{}}
	key, err := s.commentKey(r.Context(), a.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	if key == "" {
		plugin.JSON(w, 200, page)
		return
	}
	civitai, err := s.collections(key)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	input := map[string]any{"entityType": kind, "entityId": id, "sort": "Newest"}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		input["cursor"] = cursor
	}
	var reply section
	if err := civitai.call(r.Context(), "GET", "commentv3.getSection", input, &reply); err != nil {
		if refused(err) {
			plugin.JSON(w, 200, page)
			return
		}
		plugin.Problem(w, 502, "Civitai didn't send its comments")
		return
	}
	byID := map[int64]int{}
	for i, c := range reply.Comments {
		byID[c.ID] = i
	}
	// Each thread in order: a comment, then the replies Civitai opened under it.
	var add func(id int64, depth int)
	add = func(id int64, depth int) {
		i, ok := byID[id]
		if !ok || depth > 16 {
			return
		}
		c := reply.Comments[i]
		if body := markdown(c.Content); !c.Deleted && !c.Hidden && c.User != nil && body != "" {
			created, _ := time.Parse(time.RFC3339, c.CreatedAt)
			page.Items = append(page.Items, comment{Author: c.User.Username, Body: body, Created: created.Unix(),
				Depth: depth, Likes: c.ReactionCount})
		}
		for _, child := range reply.Children[strconv.FormatInt(id, 10)].IDs {
			add(child, depth+1)
		}
	}
	for _, id := range reply.RootIDs {
		add(id, 0)
	}
	page.Cursor = reply.NextCursor
	plugin.JSON(w, 200, page)
}
