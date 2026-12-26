package civitai

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestFollowsKeepCreatorsPerAccount(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	change := func(method, name string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/follows/name", nil)
		r.SetPathValue("username", name)
		if method == "PUT" {
			plugin.Handle(f.s.follow).Serve(w, r, f.account)
		} else {
			plugin.Handle(f.s.unfollow).Serve(w, r, f.account)
		}
		return w
	}
	if w := change("PUT", "wren"); w.Code != 200 {
		t.Fatalf("follow = %d %s", w.Code, w.Body)
	}
	// Following again, in another case, keeps one; a name Civitai never gives is refused.
	if w := change("PUT", "Wren"); w.Code != 200 || strings.Count(w.Body.String(), "ren") != 1 {
		t.Fatalf("follow again = %d %s", w.Code, w.Body)
	}
	if w := change("PUT", "painter"); !strings.Contains(w.Body.String(), `["painter","wren"]`) {
		t.Fatalf("follows = %s", w.Body)
	}
	if w := change("PUT", "not a name"); w.Code != 400 {
		t.Fatalf("bad name = %d", w.Code)
	}
	if w := change("DELETE", "wren"); !strings.Contains(w.Body.String(), `["painter"]`) {
		t.Fatalf("after unfollow = %s", w.Body)
	}
}
