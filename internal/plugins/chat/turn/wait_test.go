package turn

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// qwenCard is the Radiance card of the model "qwen", without the context that has Chat count tokens.
const qwenCard = `{"id":"qwen","capabilities":{"chat":true},"metadata":{"display_name":"Qwen Local"}}`

// localFleet is the row Radiance's fleet gives in localChat; none while empty.
var localFleet string

// localServed is the Chat service localChat's turn runs on.
var localServed atomic.Pointer[Service]

// ample is a hold limit no test reaches, however slow the machine: say gives up on a turn before it.
const ample = time.Minute

// localChat is testChat on the Radiance model card, which reply answers and count counts tokens
// for: Chat's turn on c ends with its last turn event, and waited collects what the conversation
// showed it waiting for.
func localChat(t *testing.T, limit time.Duration, card string, count func(http.ResponseWriter, *http.Request, *Service),
	reply http.HandlerFunc) (end plugin.ChatTurn, waited []string, content string) {
	t.Helper()
	poll, kept := answering.HoldPoll, answering.HoldLimit
	answering.HoldPoll, answering.HoldLimit = 10*time.Millisecond, limit
	t.Cleanup(func() { answering.HoldPoll, answering.HoldLimit = poll, kept })
	radianceStub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			fmt.Fprint(w, `{"data":[`+card+`]}`)
		case "POST /v1/chat/completions/input_tokens":
			// A read body lets the request's context end when Studio gives up on it.
			io.Copy(io.Discard, r.Body)
			count(w, r, localServed.Load())
		case "POST /v1/chat/completions":
			reply(w, r)
		case "GET /admin/fleet":
			if localFleet == "" {
				http.NotFound(w, r)
				return
			}
			fmt.Fprint(w, `{"models":[`+localFleet+`]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(radianceStub.Close)
	turns := make(chan plugin.ChatTurn, 16)
	waits := make(chan string, 64)
	s, a := testChat(t, nil, func(kind string, value any) {
		switch kind {
		case "chat.turn":
			turns <- value.(plugin.ChatTurn)
		case "chat.conversation.changed":
			waits <- value.(wire.Conversation).Waiting
		}
	})
	s.Radiance, a.Access.AllModels = radiance.New(radianceStub.URL, ""), true
	localServed.Store(s)
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(t.Context(), "UPDATE chat_conversations SET model='qwen' WHERE id='c'"); err != nil {
			return err
		}
		// An earlier exchange gives the reply's context a turn to leave out, so Chat counts tokens.
		_, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: "t"},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Name a wading bird"}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: "A heron."}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	end = say(t, s, a, turns, "Write three hundred words about herons")
	// Every change to the conversation carries what it waits for; waited keeps each new reason.
	last := ""
	for len(waits) > 0 {
		why := <-waits
		if why != "" && why != last {
			waited = append(waited, why)
		}
		last = why
	}
	m, err := s.conversations.Records(context.Background(), a.ID, "c", 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if last := m[len(m)-1]; last.Role == "assistant" {
		content = last.Content
	}
	return end, waited, content
}

func streamed(w http.ResponseWriter, lines ...string) {
	w.Header().Set("Content-Type", "text/event-stream")
	for _, line := range lines {
		fmt.Fprint(w, line+"\n\n")
		w.(http.Flusher).Flush()
	}
}

const answered = `data: {"choices":[{"delta":{"content":"Herons wait."},"finish_reason":"stop"}]}`

// A model Radiance loads for the reply shows as loading on the chat until its first token.
func TestLocalReplyShowsTheModelLoading(t *testing.T) {
	end, waited, content := localChat(t, ample, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, ": loading model qwen")
		time.Sleep(50 * time.Millisecond)
		streamed(w, ": loading model qwen", answered, "data: [DONE]")
	})
	if end.Status != "idle" || content != "Herons wait." || fmt.Sprint(waited) != "[Loading Qwen Local]" {
		t.Fatalf("turn %v, reply %q, waited %v", end, content, waited)
	}
}

// What the conversation shows of a call being written stays while Studio goes on checking why Radiance
// holds the reply, and past how long a reply may wait to begin.
func TestLocalReplyKeepsShowingItsPrompts(t *testing.T) {
	piece := func(arguments string) string {
		return fmt.Sprintf(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"one","function":{"arguments":%q}}]}}]}`, arguments)
	}
	rounds := 0
	// Long enough for a slow machine to begin the reply, as the test then waits it out.
	const limit = 2 * time.Second
	end, waited, _ := localChat(t, limit, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		if rounds++; rounds > 1 {
			streamed(w, answered, "data: [DONE]")
			return
		}
		streamed(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"one","function":{"name":"generate"}}]}}]}`, piece(`{"prompts":["A heron",`))
		awaitWaiting(t, "Writing prompts · 1 done")
		// A check that still ran past the limit would end the reply, and has ten polls to do so.
		time.Sleep(limit + 10*answering.HoldPoll)
		// The second prompt opens but isn't finished, so the line reads as it did.
		streamed(w, piece(`"An`))
		streamed(w, piece(` egret"]}`), `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`, "data: [DONE]")
	})
	shown := 0
	for _, why := range waited {
		if why == "Writing prompts · 1 done" {
			shown++
		}
	}
	if end.Status != "idle" || shown != 1 {
		t.Fatalf("turn %v, waited %v", end, waited)
	}
}

// A load Radiance gives up on ends the reply with its reason.
func TestLocalReplyEndsWithTheLoadFailure(t *testing.T) {
	end, _, _ := localChat(t, ample, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, ": loading model qwen", `event: error`+"\n"+`data: {"error":{"message":"model load timed out","code":"load_timeout"}}`)
	})
	if end.Status != "failed" || end.Error != "The model took too long to load" {
		t.Fatalf("turn %v", end)
	}
}

// A closed model shows loading before Radiance says anything, and a refusal for memory waits its
// Retry-After, saying so, then sends the reply again.
func TestLocalReplyWaitsForMemory(t *testing.T) {
	refused := false
	end, waited, content := localChat(t, ample, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		if !refused {
			refused = true
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			fmt.Fprint(w, `{"error":{"code":"insufficient_memory","message":"not enough memory"}}`)
			return
		}
		streamed(w, answered, "data: [DONE]")
	})
	if end.Status != "idle" || content != "Herons wait." || fmt.Sprint(waited) != "[Loading Qwen Local Waiting for a Graphics Card Loading Qwen Local]" {
		t.Fatalf("turn %v, reply %q, waited %v", end, content, waited)
	}
}

// A model that never sends a first token fails with what held it once the reply waited too long.
func TestLocalReplyStopsWaitingForAModelThatNeverStarts(t *testing.T) {
	end, _, _ := localChat(t, 400*time.Millisecond, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, ": loading model qwen")
		for r.Context().Err() == nil {
			streamed(w, ": keepalive")
			time.Sleep(20 * time.Millisecond)
		}
	})
	if end.Status != "failed" || end.Error != "Loading Qwen Local for 15 minutes, so Studio stopped waiting" {
		t.Fatalf("turn %v", end)
	}
}

// coldQwen is qwen's card while Radiance has it closed, with a context that has Chat count tokens.
const coldQwen = `{"id":"qwen","state":"cold","max_model_len":32768,"capabilities":{"chat":true},"metadata":{"display_name":"Qwen Local"}}`

// waitingIn is what the conversation c shows its reply waiting for.
func waitingIn(s *Service) string {
	return s.conversations.WaitsFor("c")
}

// awaitWaiting returns once the conversation shows its reply waiting for why, failing the test if it
// never does.
func awaitWaiting(t *testing.T, why string) {
	t.Helper()
	shown := ""
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
		if shown = waitingIn(localServed.Load()); shown == why {
			return
		}
	}
	t.Errorf("the chat shows %q, not %q", shown, why)
}

// Radiance holds a closed model's token count until it opens, so the chat shows it loading first.
func TestLocalReplyShowsTheModelLoadingWhileCounting(t *testing.T) {
	shown := ""
	end, waited, content := localChat(t, ample, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		time.Sleep(50 * time.Millisecond)
		shown = waitingIn(s)
		fmt.Fprint(w, `{"input_tokens":10}`)
	}, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, answered, "data: [DONE]")
	})
	if end.Status != "idle" || content != "Herons wait." || shown != "Loading Qwen Local" || fmt.Sprint(waited) != "[Loading Qwen Local]" {
		t.Fatalf("turn %v, reply %q, shown %q, waited %v", end, content, shown, waited)
	}
}

// A reply and the count before it say that Radiance restores their model, and how far a load is,
// which Radiance's keepalive naming the model doesn't set back.
func TestLocalReplyFollowsTheFleet(t *testing.T) {
	t.Cleanup(func() { localFleet = "" })
	localFleet = `{"id":"qwen","state":"loading","doing":"restoring","restore_seconds":3.2}`
	counting, _, _ := localChat(t, ample, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		awaitWaiting(t, "Restoring Qwen Local · Usually 3 s")
		fmt.Fprint(w, `{"input_tokens":10}`)
	}, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, answered, "data: [DONE]")
	})
	localFleet = `{"id":"qwen","state":"loading","doing":"loading","load_progress":{"phase":"reading","read_bytes":2,"total_bytes":5}}`
	end, waited, _ := localChat(t, ample, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
		awaitWaiting(t, "Loading Qwen Local · 40% Read")
		streamed(w, ": loading model qwen")
		time.Sleep(50 * time.Millisecond)
		streamed(w, answered, "data: [DONE]")
	})
	if counting.Status != "idle" || end.Status != "idle" || fmt.Sprint(waited) != "[Loading Qwen Local Loading Qwen Local · 40% Read]" {
		t.Fatalf("turns %v and %v, waited %v", counting, end, waited)
	}
}

// Stop ends a reply whose token count waits for the model to load, leaving an empty reply marked Stopped.
func TestLocalReplyStopsWhileCounting(t *testing.T) {
	var served *Service
	end, _, _ := localChat(t, ample, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		served = s
		s.mu.Lock()
		stop := s.running["c"]
		s.mu.Unlock()
		stop(answering.ErrStopped)
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}, nil)
	m, err := served.conversations.Records(context.Background(), 1, "c", 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if last := m[len(m)-1]; end.Status != "stopped" || last.Role != "assistant" || last.Stats == nil || !last.Stats.Stopped {
		t.Fatalf("turn %v, last %+v", end, last)
	}
}

// A token count held past the hold limit ends the reply with what held it.
func TestLocalReplyStopsWaitingForACount(t *testing.T) {
	end, _, _ := localChat(t, 100*time.Millisecond, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}, nil)
	if end.Status != "failed" || end.Error != "Loading Qwen Local for 15 minutes, so Studio stopped waiting" {
		t.Fatalf("turn %v", end)
	}
}

// An open model's tokens are counted exactly, with nothing shown waiting.
func TestLocalReplyCountsAnOpenModel(t *testing.T) {
	counted := false
	open := strings.Replace(coldQwen, "cold", "resident", 1)
	end, waited, content := localChat(t, ample, open, func(w http.ResponseWriter, r *http.Request, s *Service) {
		counted = true
		fmt.Fprint(w, `{"input_tokens":10}`)
	}, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, answered, "data: [DONE]")
	})
	if end.Status != "idle" || content != "Herons wait." || !counted || len(waited) > 0 {
		t.Fatalf("turn %v, reply %q, counted %v, waited %v", end, content, counted, waited)
	}
}

// A count refused for memory waits its Retry-After, saying so, then counts again; any other
// refusal ends the reply with its reason.
func TestLocalReplyCountWaitsForMemory(t *testing.T) {
	refused := false
	end, waited, content := localChat(t, ample, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		if !refused {
			refused = true
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			fmt.Fprint(w, `{"error":{"code":"insufficient_memory","message":"not enough memory"}}`)
			return
		}
		fmt.Fprint(w, `{"input_tokens":10}`)
	}, func(w http.ResponseWriter, r *http.Request) {
		streamed(w, answered, "data: [DONE]")
	})
	if end.Status != "idle" || content != "Herons wait." || fmt.Sprint(waited) != "[Loading Qwen Local Waiting for a Graphics Card Loading Qwen Local]" {
		t.Fatalf("turn %v, reply %q, waited %v", end, content, waited)
	}
	end, _, _ = localChat(t, ample, coldQwen, func(w http.ResponseWriter, r *http.Request, s *Service) {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprint(w, `{"error":{"code":"model_failed","message":"the model failed to open"}}`)
	}, nil)
	if end.Status != "failed" || end.Error == "" || strings.Contains(end.Error, "15 minutes") {
		t.Fatalf("turn %v", end)
	}
}

// A title refused for memory waits its Retry-After and asks again, rather than keeping the prompt.
func TestTitleWaitsForMemory(t *testing.T) {
	kept := answering.HoldLimit
	answering.HoldLimit = ample
	t.Cleanup(func() { answering.HoldLimit = kept })
	var calls atomic.Int32
	radianceStub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		if r.URL.Path == "/v1/models" {
			fmt.Fprint(w, `{"data":[`+strings.Replace(coldQwen, "cold", "resident", 1)+`]}`)
			return
		}
		if calls.Add(1) == 1 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			fmt.Fprint(w, `{"error":{"code":"insufficient_memory","message":"not enough memory"}}`)
			return
		}
		streamed(w, `data: {"choices":[{"delta":{"content":"{\"title\": \"Herons At Rest\"}"},"finish_reason":"stop"}]}`, "data: [DONE]")
	}))
	t.Cleanup(radianceStub.Close)
	s, a := testChat(t, nil, func(string, any) {})
	s.Radiance, s.Assistant, a.Access.AllModels = radiance.New(radianceStub.URL, ""), &choosing.Assistant{}, true
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(t.Context(), "UPDATE chat_conversations SET model='qwen', title_auto=1 WHERE id='c'"); err != nil {
			return err
		}
		_, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: "t"},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Name a wading bird"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s.title(t.Context(), a, wire.Conversation{ID: "c", Model: "qwen"}, "A heron.")
	var title string
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT title FROM chat_conversations WHERE id='c'").Scan(&title)
	}); err != nil {
		t.Fatal(err)
	}
	if title != "Herons At Rest" || calls.Load() != 2 {
		t.Fatalf("title %q after %d requests", title, calls.Load())
	}
}

// leaves ends a reply as Radiance does once its model makes way for another.
var leaves = []string{`data: {"choices":[{"delta":{},"finish_reason":"error"}]}`,
	`data: {"error":{"message":"this model is stopping or leaving its cards; send the request again","type":"rate_limit_error","param":null,"code":"server_overloaded"}}`, "data: [DONE]"}

// A reply cut short because its model made way for another keeps its words and carries on once,
// saying why it waits; cut again, it ends with a plain reason.
func TestLocalReplyContinuesOnceAfterMakingWay(t *testing.T) {
	saved := answering.RetryDelays
	answering.RetryDelays = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { answering.RetryDelays = saved })
	text := `data: {"choices":[{"delta":{"content":"Herons stand"}}]}`
	thought := `data: {"choices":[{"delta":{"reasoning_content":"Which heron?"}}]}`
	for name, test := range map[string]struct {
		cuts            [][]string
		status, content string
		calls           int
		nudged          bool
	}{
		"mid-reply":       {[][]string{append([]string{text}, leaves...)}, "idle", "Herons wait.", 2, true},
		"twice":           {[][]string{append([]string{text}, leaves...), append([]string{text}, leaves...)}, "failed", "Herons stand", 2, true},
		"reasoning":       {[][]string{append([]string{thought}, leaves...)}, "idle", "Herons wait.", 2, false},
		"reasoning twice": {[][]string{append([]string{thought}, leaves...), append([]string{thought}, leaves...)}, "failed", "", 2, false},
		"before a word":   {[][]string{leaves[1:]}, "idle", "Herons wait.", 2, false},
	} {
		t.Run(name, func(t *testing.T) {
			calls, last := 0, ""
			end, waited, content := localChat(t, ample, qwenCard, nil, func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				last = string(body)
				if calls++; calls <= len(test.cuts) {
					streamed(w, test.cuts[calls-1]...)
					return
				}
				streamed(w, ": loading model qwen", answered, "data: [DONE]")
			})
			if end.Status != test.status || test.status == "failed" && end.Error != radiance.MadeWayReason || calls != test.calls {
				t.Fatalf("turn %+v after %d calls", end, calls)
			}
			if content != test.content && test.content != "" {
				t.Errorf("the thread ends %q", content)
			}
			if !strings.Contains(fmt.Sprint(waited), "Loading Qwen Local "+answering.PausedLine) || strings.Contains(fmt.Sprint(waited), "Retrying") {
				t.Errorf("the chat waited for %q", waited)
			}
			if nudged := strings.Contains(last, briefing.ContinueNudge) && strings.Contains(last, "Herons stand"); nudged != test.nudged {
				t.Errorf("the model was last sent %s", last)
			}
		})
	}
}
