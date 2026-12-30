package reddit

import (
	"context"
	"net/url"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// userSorts are the orders Redlib lists a user's comments in.
var userSorts = map[string]bool{"": true, "hot": true, "new": true, "top": true, "controversial": true}

type commentsQuery struct {
	Name  string `json:"-" path:"name"`
	Sort  string `json:"-" query:"sort"`
	After string `json:"-" query:"after"`
}

type commentPage struct {
	Items []comment `json:"items"`
	Next  string    `json:"next,omitempty"`
}

// userComments answers a page of a user's comments from Redlib's page of them, each with the post it
// answers, newest first unless `sort` names another order; `after` pages on.
func (s *service) userComments(ctx context.Context, _ accounts.Account, in commentsQuery) (commentPage, error) {
	if !community.MatchString(in.Name) || !userSorts[in.Sort] || (in.After != "" && !afterID.MatchString(in.After)) {
		return commentPage{}, plugin.ToolError{Message: "Choose a Reddit user"}
	}
	query := url.Values{}
	if in.Sort != "" {
		query.Set("sort", in.Sort)
	}
	if in.After != "" {
		query.Set("after", in.After)
	}
	path := "/user/" + in.Name + "/comments"
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	page, err := s.fetchPage(ctx, path)
	if err != nil {
		return commentPage{}, plugin.Refuse(502, "Reddit didn't answer; try again shortly")
	}
	items := []comment{}
	for _, c := range page.comments {
		if c.Post == nil || s.hides(c.Post.Subreddit) {
			continue
		}
		c.Author = in.Name
		c.Metadata = promptIn(c.Body)
		items = append(items, c)
	}
	return commentPage{items, page.next}, nil
}
