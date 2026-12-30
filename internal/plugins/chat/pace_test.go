package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestThinkingEffort(t *testing.T) {
	t.Parallel()
	for _, test := range []struct{ model, thinking, want string }{
		{"cloud/talker", "", "low"},
		{"cloud/talker", "off", "none"},
		{"cloud/talker", "high", "high"},
		{"qwen-local", "", ""},
		{"qwen-local", "medium", "medium"},
	} {
		if got := thinkingEffort(wire.Conversation{Model: test.model, Thinking: test.thinking}); got != test.want {
			t.Errorf("%s at %q asks for %q, want %q", test.model, test.thinking, got, test.want)
		}
	}
}

// A run its call left unnamed queues before it is named, already under the person's words, which a
// restart would leave it with; the name that follows leaves one the person has given since.
func TestARunIsNamedAfterItQueues(t *testing.T) {
	t.Parallel()
	for name, renamed := range map[string]string{"named": "", "renamed by the person": "Mine"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			queued, name := make(chan struct{}), make(chan struct{})
			s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
				<-queued
				<-name
				return radiance.ChatMessage{Role: "assistant", Content: `{"title":"Harbour Fog","notes":"Fog over boats."}`}, nil
			}, func(string, any) {})
			tool := plugin.Tool{Call: func(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
				defer close(queued)
				jobs, err := s.Store.CreateJobBatch(ctx, []store.Job{{AccountID: a.ID, Kind: "image", Model: "m", Request: []byte(`{"prompt":"fog"}`),
					Origin: "chat", Run: jobrequest.Run(ctx), SetTitle: jobrequest.RunTitle(ctx)}}, nil, nil)
				if err != nil {
					return nil, err
				}
				return map[string]any{"jobs": []map[string]any{{"id": jobs[0].ID}}}, nil
			}}
			c := wire.Conversation{ID: "c", Model: "cloud/talker", Turn: "t"}
			if _, err := s.runTool(t.Context(), a, c, "make a foggy harbour", "generate", tool, json.RawMessage(`{"prompts":["fog"]}`)); err != nil {
				t.Fatal(err)
			}
			titled := func() (title, notes string) {
				if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
					return tx.QueryRowContext(t.Context(), "SELECT title, notes FROM sets").Scan(&title, &notes)
				}); err != nil {
					t.Fatal(err)
				}
				return title, notes
			}
			if title, _ := titled(); title != "make a foggy harbour" {
				t.Fatalf("a run waiting for its name is called %q", title)
			}
			want := "Harbour Fog"
			if renamed != "" {
				want = renamed
				if err := s.Store.UpdateSet(t.Context(), a.ID, 1, &renamed, nil, nil); err != nil {
					t.Fatal(err)
				}
			}
			close(name)
			s.wg.Wait()
			if title, notes := titled(); title != want || notes != "Fog over boats." {
				t.Fatalf("the run is called %q (%q), want %q", title, notes, want)
			}
		})
	}
}

// The conversation shows how many of a batch's prompts are written, and clears it once they are.
func TestAChatShowsPromptsBeingWritten(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var shown []string
	s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{Role: "assistant", Content: `{"prompt":"A heron"}`}, nil
	}, func(_ string, value any) {
		if c, ok := value.(wire.Conversation); ok {
			mu.Lock()
			shown = append(shown, c.Waiting)
			mu.Unlock()
		}
	})
	wrote := s.progress(a, wire.Conversation{ID: "c"}, 3)
	if err := s.eachPrompt(t.Context(), a, "cloud/talker", make([][]radiance.ChatMessage, 3), func(int, string) string { return "" }, func(int, string, string) { wrote() }); err != nil {
		t.Fatal(err)
	}
	s.conversations.Wait(a.ID, "c", "")
	if want := []string{"Writing prompts · 0 of 3", "Writing prompts · 1 of 3", "Writing prompts · 2 of 3", "Writing prompts · 3 of 3", ""}; !slices.Equal(shown, want) {
		t.Fatalf("the chat showed %q, want %q", shown, want)
	}
}

func TestReadCallCountsFinishedPrompts(t *testing.T) {
	t.Parallel()
	for arguments, want := range map[string]int{
		``:                                     0,
		`{"title":"prompts"`:                   0,
		`{"title":"A","prompts":["one","tw`:    1,
		`{"title":"A","prompts":["one","two"`:  2,
		`{"prompts":["one"],"models":["a","b"`: 1,
		`{"settings":{"prompts":["x"]}`:        0,
	} {
		if got := len(readCall(arguments).prompts); got != want {
			t.Errorf("%s holds %d, want %d", arguments, got, want)
		}
	}
}

// Prompts a call already gives and long lookups from before the previous turn leave a reply's
// prompt; what a generation call did, taste and the latest turns stay whole.
func TestTrim(t *testing.T) {
	t.Parallel()
	long := `{"items":"` + strings.Repeat("x", longLookup) + `"}`
	var records []wire.Message
	turn := func(tool, arguments, result string) {
		id := fmt.Sprint(len(records))
		records = append(records, wire.Message{ID: int64(len(records) + 1), ChatMessage: radiance.ChatMessage{Role: "user", Content: "Go on"}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: id, Function: radiance.ChatFunction{Name: tool, Arguments: arguments}}}}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: result}})
	}
	turn("search", `{}`, long)
	turn("taste", `{}`, long)
	turn("dream", `{}`, long)
	turn("generate", `{"prompts":["A heron"]}`, `{"jobs":[{"id":1,"prompt":"A heron"},{"id":2,"prompt":"A new gull"},{"id":3,"prompt":"A new gull"}],"ahead":0}`)
	turn("search", `{}`, long)
	turn("search", `{}`, long)
	out := trim(records, func(tool string) bool { return tool == "dream" })
	for i, want := range map[int]string{5: long, 8: long, 11: `{"ahead":0,"jobs":[{"id":1},{"id":2,"prompt":"A new gull"},{"id":3}]}`, 14: long, 17: long} {
		if out[i].Content != want {
			t.Errorf("result %d reads %.80s, want %.80s", i, out[i].Content, want)
		}
	}
	if !strings.HasSuffix(out[2].Content, "(cut short; call search again for the rest)") || len(out[2].Content) > keptLookup+100 {
		t.Errorf("an old lookup stays long: %d", len(out[2].Content))
	}
}

func TestAboutVideo(t *testing.T) {
	t.Parallel()
	said := func(words string) []wire.Message {
		return []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: words}}}
	}
	call := radiance.ChatCall{Function: radiance.ChatFunction{Name: "generate", Arguments: `{"kind":"video"}`}}
	for name, test := range map[string]struct {
		c       wire.Conversation
		records []wire.Message
		want    bool
	}{
		"pictures":     {records: said("A 35mm film photo of an eclipse")},
		"asked for":    {records: said("Now make a video of it"), want: true},
		"instructions": {c: wire.Conversation{Instructions: "Everything here is an animation"}, records: said("A heron"), want: true},
		"called":       {records: []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}}}, want: true},
	} {
		if got := aboutVideo(test.c, test.records); got != test.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}
