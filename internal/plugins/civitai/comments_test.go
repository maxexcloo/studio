package civitai

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
)

func TestCommentsListThreadsInOrderAndPage(t *testing.T) {
	t.Parallel()
	f := civitaitest.New(t)
	s := newService(f.Services, f.Client, "")
	read := func(query string) browse.CommentPage {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.browse.Comments).Serve(w, httptest.NewRequest("GET", "/comments?"+query, nil), f.Account)
		var page browse.CommentPage
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 {
			t.Fatalf("comments %s = %d %s", query, w.Code, w.Body)
		}
		return page
	}
	// With no key to ask with there are none to show.
	if page := read("kind=media&id=10"); len(page.Items) != 0 {
		t.Fatalf("comments without a key = %+v", page)
	}
	w := httptest.NewRecorder()
	plugin.Handle(s.account.Connect).Serve(w, httptest.NewRequest("PUT", "/sync", strings.NewReader(`{"key":"good"}`)), f.Account)
	if w.Code != 200 {
		t.Fatalf("connect = %d %s", w.Code, w.Body)
	}
	s.wg.Wait()
	page := read("kind=media&id=10")
	if len(page.Items) != 2 || page.Cursor != "next" {
		t.Fatalf("first page = %+v", page)
	}
	if c := page.Items[0]; c.Author != "robin" || c.Body != "Lovely **ink**" || c.Depth != 0 || c.Likes != 3 || c.Created != 1793577600 {
		t.Fatalf("comment = %+v", c)
	}
	// A reply follows what it answers, set in; a deleted comment is left out.
	if c := page.Items[1]; c.Author != "painter" || c.Depth != 1 {
		t.Fatalf("reply = %+v", c)
	}
	if page := read("kind=media&id=10&cursor=next"); len(page.Items) != 1 || page.Items[0].Author != "wren" || page.Cursor != "" {
		t.Fatalf("second page = %+v", page)
	}
	// None, and what Civitai doesn't have, both read as none.
	if page := read("kind=model&id=7"); len(page.Items) != 0 {
		t.Fatalf("model comments = %+v", page)
	}
	if page := read("kind=media&id=11"); len(page.Items) != 0 {
		t.Fatalf("missing image's comments = %+v", page)
	}
	w = httptest.NewRecorder()
	plugin.Handle(s.browse.Comments).Serve(w, httptest.NewRequest("GET", "/comments?kind=post&id=1", nil), f.Account)
	if w.Code != 400 {
		t.Fatalf("unknown kind = %d", w.Code)
	}
}
