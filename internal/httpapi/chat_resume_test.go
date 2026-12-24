package httpapi_test

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A reply Studio's shutdown cuts stays running and finishes when Studio starts again.
func TestChatResumesARestartCutReply(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var held atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		// The first reply holds until Studio stops; the resumed one answers.
		if r.URL.Path == "/v1/chat/completions" && bytes.Contains(data, []byte("fixture:hold Partial")) && held.Swap(true) {
			data = bytes.ReplaceAll(data, []byte("fixture:hold Partial"), []byte("fixture:reply Resumed."))
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	dir := t.TempDir()
	start := func() apitest.Fixture {
		return apitest.PluginStudioIn(t, dir, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}}, map[string]config.Plugin{"chat": {Enabled: true}})
	}
	first := start()
	ev := apitest.Stream(t, first, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, first, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, first, "POST", path+"/messages", `{"content":"fixture:hold Partial"}`, nil, 202).Body.Close()
	apitest.EventOf(t, ev, "chat.delta")
	first.Stop()
	type thread struct {
		Conversation struct{ Status, Error string }
		Messages     []radiance.ChatMessage
	}
	if got := apitest.ReadJSON[thread](t, apitest.Request(t, first, "GET", path, "", nil, 200)); got.Conversation.Status != "running" {
		t.Fatalf("a cut reply should stay running: %+v", got.Conversation)
	}
	second := start()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		got := apitest.ReadJSON[thread](t, apitest.Request(t, second, "GET", path, "", nil, 200))
		if got.Conversation.Status == "idle" && len(got.Messages) == 2 && strings.Contains(got.Messages[1].Content, "Resumed.") {
			break
		}
		if got.Conversation.Status == "failed" || time.Now().After(deadline) {
			t.Fatalf("the reply should resume: %+v", got)
		}
	}
}
