package civitai

import (
	"context"
	"database/sql"
	"errors"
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

type commentFilters struct {
	Kind   string `json:"-" query:"kind"`
	ID     string `json:"-" query:"id"`
	Cursor string `json:"-" query:"cursor"`
}

// comments lists a model's, image's or video's comments, read-only. With no key to ask with, or
// where Civitai turns the request down, there are none to show.
func (s *service) comments(ctx context.Context, a store.Account, in commentFilters) (commentPage, error) {
	kind := commentKinds[in.Kind]
	id, err := strconv.ParseInt(in.ID, 10, 64)
	if kind == "" || err != nil || id <= 0 {
		return commentPage{}, plugin.ToolError{Message: "Choose a Civitai model, image or video"}
	}
	if !a.Access.Features["uncensoredModels"] {
		if kind == "model" {
			_, err = s.load(ctx, a, id)
		} else {
			_, err = s.findMedia(ctx, a, id)
		}
		if err != nil {
			return commentPage{}, err
		}
	}
	page := commentPage{Items: []comment{}}
	key, err := s.commentKey(ctx, a.ID)
	if err != nil || key == "" {
		return page, err
	}
	civitai, err := s.collections(key)
	if err != nil {
		return page, err
	}
	input := map[string]any{"entityType": kind, "entityId": id, "sort": "Newest"}
	if in.Cursor != "" {
		input["cursor"] = in.Cursor
	}
	var reply section
	if err := civitai.call(ctx, "GET", "commentv3.getSection", input, &reply); err != nil {
		if refused(err) {
			return page, nil
		}
		return page, plugin.Refuse(502, "Civitai didn't send its comments")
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
	return page, nil
}
