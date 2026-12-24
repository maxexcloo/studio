package httpapi_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A reply keeps its model, its length as Radiance counted it and how long it took, so they show
// after a reload.
func TestChatRepliesKeepTheirStats(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := apitest.Stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"fixture:reply Four words of reply."}`, nil, 202).Body.Close()
	for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
	}
	type stats struct {
		Model                    string
		OutputTokens, DurationMS int64
	}
	h := apitest.ReadJSON[struct {
		Messages []struct {
			Role  string
			Stats *stats
		}
	}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if h.Messages[0].Stats != nil {
		t.Fatalf("a user message has no stats: %+v", h.Messages[0])
	}
	if got := h.Messages[1].Stats; got == nil || got.Model != "fixture-chat" || got.OutputTokens != 4 || got.DurationMS < 0 {
		t.Fatalf("the reply should keep its stats: %+v", got)
	}
}
