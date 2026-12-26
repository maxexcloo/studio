package reddit

import (
	"net/http"
	"net/url"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// userSorts are the orders Redlib lists a user's comments in.
var userSorts = map[string]bool{"": true, "hot": true, "new": true, "top": true, "controversial": true}

// userComments answers a page of a user's comments from Redlib's page of them, each with the post it
// answers, newest first unless `sort` names another order; `after` pages on.
func (s *service) userComments(w http.ResponseWriter, r *http.Request, a store.Account) {
	name, q := r.PathValue("name"), r.URL.Query()
	if !community.MatchString(name) || !userSorts[q.Get("sort")] || (q.Get("after") != "" && !afterID.MatchString(q.Get("after"))) {
		plugin.Problem(w, 400, "Choose a Reddit user")
		return
	}
	query := url.Values{}
	for _, key := range []string{"sort", "after"} {
		if q.Get(key) != "" {
			query.Set(key, q.Get(key))
		}
	}
	path := "/user/" + name + "/comments"
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	page, err := s.fetchPage(r.Context(), path)
	if err != nil {
		plugin.Problem(w, 502, "Reddit didn't answer; try again shortly")
		return
	}
	items := []comment{}
	for _, c := range page.comments {
		if c.Post == nil || s.hides(c.Post.Subreddit) {
			continue
		}
		c.Author = name
		c.Metadata = promptIn(c.Body)
		items = append(items, c)
	}
	plugin.JSON(w, 200, struct {
		Items []comment `json:"items"`
		Next  string    `json:"next,omitempty"`
	}{items, page.next})
}
