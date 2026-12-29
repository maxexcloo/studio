package httpapi_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
)

// The model list reads Radiance's once however many models it has, and answers a page that has it
// already with no body until it changes.
func TestModelsAreReadOnceAndRevalidated(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	var extra atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		asked.Add(1)
		cards := []string{}
		for i := range 30 {
			cards = append(cards, fmt.Sprintf(`{"id":"gum-%d","capabilities":{"tasks":["text-to-image"]}}`, i))
		}
		if extra.Load() {
			cards = append(cards, `{"id":"wattle","capabilities":{"tasks":["text-to-image"]}}`)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[%s]}`, strings.Join(cards, ","))
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)

	asked.Store(0)
	res := apitest.Request(t, f, "GET", "/api/models", "", nil, 200)
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || !strings.Contains(string(body), "gum-29") {
		t.Fatalf("models: %s %v", body, err)
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("one model list asked Radiance %d times, want once", n)
	}
	tag := res.Header.Get("ETag")
	if !strings.HasPrefix(tag, `W/"`) {
		t.Fatalf("ETag %q", tag)
	}
	same := apitest.Request(t, f, "GET", "/api/models", "", map[string]string{"If-None-Match": tag}, http.StatusNotModified)
	rest, _ := io.ReadAll(same.Body)
	same.Body.Close()
	if len(rest) != 0 || same.Header.Get("ETag") != tag {
		t.Errorf("unchanged models answered %d bytes and ETag %q", len(rest), same.Header.Get("ETag"))
	}
	extra.Store(true)
	changed := apitest.Request(t, f, "GET", "/api/models", "", map[string]string{"If-None-Match": tag}, 200)
	changed.Body.Close()
	if changed.Header.Get("ETag") == tag {
		t.Error("changed models kept their ETag")
	}
}
