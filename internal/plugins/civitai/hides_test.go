package civitai

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestHidesKeepWhatEachAccountHid(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	f.s.Enabled = func(string) bool { return false }
	f.s.PublishCore = f.s.Publish
	f.s.hiding = plugin.Hides{Services: f.s.Services, Source: "civitai", Table: "civitai_hides", Kinds: []string{"media", "model", "creator"},
		Changed: func(int64, plugin.HideChange) {}}
	call := func(method, kind, key, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/hides", bytes.NewBufferString(body))
		r.SetPathValue("kind", kind)
		r.SetPathValue("key", key)
		if method == "PUT" {
			plugin.Handle(f.s.hiding.Hide).Serve(w, r, f.account)
		} else {
			plugin.Handle(f.s.hiding.Unhide).Serve(w, r, f.account)
		}
		return w
	}
	if w := call("PUT", "creator", "wren", `{"name":"wren"}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"key":"wren"`) {
		t.Fatalf("hide = %d %s", w.Code, w.Body)
	}
	if w := call("PUT", "subreddit", "pics", `{"name":"pics"}`); w.Code != 400 {
		t.Fatalf("a kind Civitai has no such thing as = %d", w.Code)
	}
	if w := call("DELETE", "creator", "Wren", ""); w.Code != 200 || strings.Contains(w.Body.String(), "wren") {
		t.Fatalf("unhide = %d %s", w.Code, w.Body)
	}
}
