package turn

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A reply dropped while it reasons, or left blank, is written again, and an open thread shows only
// the newest attempt.
func TestARetriedReplyShowsOnlyItsNewestAttempt(t *testing.T) {
	saved := answering.RetryDelays
	answering.RetryDelays = []time.Duration{time.Millisecond}
	t.Cleanup(func() { answering.RetryDelays = saved })
	for name, first := range map[string]func(http.ResponseWriter){
		"dropped": func(w http.ResponseWriter) {
			// Past the deltas' batching, so the first attempt's reasoning has been published.
			time.Sleep(200 * time.Millisecond)
			panic(http.ErrAbortHandler)
		},
		"blank": func(w http.ResponseWriter) {
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		},
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls++
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Attempt %d.\"}}]}\n\n", calls)
				w.(http.Flusher).Flush()
				if calls == 1 {
					first(w)
					return
				}
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Done.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			}))
			defer upstream.Close()
			var mu sync.Mutex
			var shown, atSave string
			turns := make(chan plugin.ChatTurn, 8)
			s, a := testChat(t, func(ctx context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
				return asking.Ask(ctx, radiance.New(upstream.URL, "k"), "m", []radiance.ChatMessage{{Role: "user", Content: "Hi"}}, nil, delta)
			}, func(kind string, value any) {
				mu.Lock()
				defer mu.Unlock()
				switch v := value.(type) {
				case wire.StreamedText:
					if kind == "chat.thinking" {
						shown += v.Text
					}
				case wire.DroppedDraft:
					shown = ""
				case wire.ThreadMessage:
					if v.Message.Role == "assistant" {
						atSave = shown
					}
				case plugin.ChatTurn:
					turns <- v
				}
			})
			say(t, s, a, turns, "Hi")
			s.wait()
			mu.Lock()
			defer mu.Unlock()
			if atSave != "Attempt 2." {
				t.Fatalf("the open thread shows %q, want only the second attempt", atSave)
			}
		})
	}
}
