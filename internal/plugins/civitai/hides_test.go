package civitai

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
)

func TestHidesKeepWhatEachAccountHid(t *testing.T) {
	t.Parallel()
	f := civitaitest.New(t)
	f.Services.Enabled = func(string) bool { return false }
	s := newService(f.Services, f.Client, "")
	call := func(method, kind, key, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/hides", bytes.NewBufferString(body))
		r.SetPathValue("kind", kind)
		r.SetPathValue("key", key)
		if method == "PUT" {
			plugin.Handle(s.hiding.Hide).Serve(w, r, f.Account)
		} else {
			plugin.Handle(s.hiding.Unhide).Serve(w, r, f.Account)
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
