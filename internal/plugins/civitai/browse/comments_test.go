package browse

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestCommentsGateUncensoredAccess(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/models/7":
			w.Write([]byte(`{"id":7,"name":"Mature","nsfw":true}`))
		case "/images":
			w.Write([]byte(`{"items":[{"id":10,"url":"https://image.civitai.com/a.jpg","nsfwLevel":"X"}]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	from := site.New(plugin.Services{}, client, "")
	s := New(plugin.Services{}, from)
	restricted := accounts.Account{ID: 2, Access: accounts.Access{Features: map[string]bool{"uncensoredModels": false}}}
	for _, query := range []string{"kind=model&id=7", "kind=media&id=10"} {
		w := httptest.NewRecorder()
		plugin.Handle(s.Comments).Serve(w, httptest.NewRequest("GET", "/comments?"+query, nil), restricted)
		if w.Code != 404 {
			t.Fatalf("restricted comments %s = %d %s, want 404", query, w.Code, w.Body)
		}
	}
}
