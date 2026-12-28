package chat_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// pictures are prompts no check would reword.
var pictures = []string{
	"A lighthouse keeper climbs a spiral stair with a brass lantern.",
	"Two cyclists race through puddles under plane trees.",
	"A baker slides sourdough into a wood oven before sunrise.",
	"An astronomer polishes a telescope mirror inside a cold dome.",
	"Children fly paper kites over a windy salt flat.",
	"A violinist rehearses alone in an empty train depot.",
}

// said is a message a scripted model is sent.
type said struct {
	Role, Content string
	Calls         []radiance.ChatCall `json:"tool_calls"`
}

// script answers a chat's model and its scene writer in place of the fake Radiance.
type script struct {
	// reply answers the chat's round-th request, from 0, by the pieces it streams.
	reply func(round int, messages []said, stream *stream)
	// scene writes the n-th scene asked for, from 0; end closes when the writer's request does.
	scene func(n int, end <-chan struct{}) string

	mu             sync.Mutex
	rounds, scenes int
	names          int
}

// stream is a scripted reply on its way.
type stream struct {
	w    http.ResponseWriter
	r    *http.Request
	done bool
}

func (s *stream) chunk(delta map[string]any, finish string) {
	reason := any(nil)
	if finish != "" {
		reason, s.done = finish, true
	}
	data, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}}})
	fmt.Fprintf(s.w, "data: %s\n\n", data)
	s.w.(http.Flusher).Flush()
}

// text says something and ends the reply.
func (s *stream) text(words string) {
	s.chunk(map[string]any{"content": words}, "stop")
}

// call starts a generate call, whose arguments follow in pieces.
func (s *stream) call(id string, pieces ...string) {
	s.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": id, "type": "function",
		"function": map[string]string{"name": "generate", "arguments": ""}}}}, "")
	for _, piece := range pieces {
		s.more(piece)
	}
}

func (s *stream) more(piece string) {
	s.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "function": map[string]string{"arguments": piece}}}}, "")
}

// end finishes a reply of calls.
func (s *stream) end() { s.chunk(map[string]any{}, "tool_calls") }

func (s *script) serve(t *testing.T) string {
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(data))
		var body struct{ Messages []said }
		if r.URL.Path != "/v1/chat/completions" || json.Unmarshal(data, &body) != nil || len(body.Messages) == 0 {
			fake.ServeHTTP(w, r)
			return
		}
		switch system := body.Messages[0].Content; {
		case strings.Contains(system, "one picture of a series"):
			s.mu.Lock()
			n := s.scenes
			s.scenes++
			s.mu.Unlock()
			reply, _ := json.Marshal(map[string]string{"prompt": s.scene(n, r.Context().Done())})
			apitest.ChatReply(w, string(reply))
		case strings.Contains(system, "Name a run"):
			s.mu.Lock()
			s.names++
			s.mu.Unlock()
			apitest.ChatReply(w, `{"title":"Named Run","notes":"What it explores."}`)
		case strings.Contains(system, "You are the Studio assistant."):
			s.mu.Lock()
			round := s.rounds
			s.rounds++
			s.mu.Unlock()
			w.Header().Set("Content-Type", "text/event-stream")
			st := &stream{w: w, r: r}
			if s.reply(round, body.Messages, st); st.done {
				fmt.Fprint(w, "data: [DONE]\n\n")
			}
		default:
			fake.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	return upstream.URL
}

func batchStudio(t *testing.T, dir, url string) apitest.Fixture {
	return apitest.PluginStudioIn(t, dir, url, map[string]plugin.Plugin{"chat": chat.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{"chat": {Enabled: true}})
}

// ask opens a chat and sends it a message, returning the chat's path.
func ask(t *testing.T, f apitest.Fixture) string {
	base := "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Pictures of people at work"}`, nil, 202).Body.Close()
	return path
}

// queuedJob is a job as the database holds it.
type queuedJob struct {
	Prompt, Model, Status, Title string
	Set, Group                   int64
	Draft                        bool
}

func jobsOf(t *testing.T, f apitest.Fixture) (out []queuedJob) {
	t.Helper()
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), `SELECT j.prompt,j.model,j.status,s.title,j.set_id,coalesce(j.group_id,j.id),j.draft FROM jobs j JOIN sets s ON s.id=j.set_id ORDER BY j.id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var j queuedJob
			if err := rows.Scan(&j.Prompt, &j.Model, &j.Status, &j.Title, &j.Set, &j.Group, &j.Draft); err != nil {
				return err
			}
			out = append(out, j)
		}
		return rows.Err()
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// until waits for something to hold.
func until(t *testing.T, what string, holds func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); !holds(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("waited for %s", what)
		}
	}
}

type thread struct {
	Conversation struct{ Status, Error, Waiting string }
	Messages     []radiance.ChatMessage
}

func read(t *testing.T, f apitest.Fixture, path string) thread {
	t.Helper()
	return apitest.ReadJSON[thread](t, apitest.Request(t, f, "GET", path, "", nil, 200))
}

func settled(t *testing.T, f apitest.Fixture, path string) thread {
	t.Helper()
	until(t, "the reply to end", func() bool { return read(t, f, path).Conversation.Status != "running" })
	return read(t, f, path)
}

func promptsOf(jobs []queuedJob) []string {
	out := []string{}
	for _, j := range jobs {
		out = append(out, j.Prompt)
	}
	return out
}

// oneRun checks that the jobs are one run, with one group and title.
func oneRun(t *testing.T, jobs []queuedJob, title string) {
	t.Helper()
	for _, j := range jobs {
		if j.Set != jobs[0].Set || j.Group != jobs[0].Group || j.Title != title {
			t.Fatalf("the jobs are not one run named %q: %+v", title, jobs)
		}
	}
}

func generateArgs(settings map[string]any) string {
	args, _ := json.Marshal(settings)
	return string(args)
}

// lastResult is the tool result a scripted model was last sent.
func lastResult(messages []said) string {
	for _, m := range slices.Backward(messages) {
		if m.Role == "tool" {
			return m.Content
		}
	}
	return ""
}

// Each scene queues as soon as it is written, all as one run named once, and the first drafts with
// the rest of a bulk run.
func TestChatQueuesEachSceneAsItIsWritten(t *testing.T) {
	t.Parallel()
	first := make(chan struct{})
	s := &script{
		scene: func(n int, end <-chan struct{}) string {
			if n > 0 {
				select {
				case <-first:
				case <-end:
				}
			}
			return pictures[n]
		},
		reply: func(round int, _ []said, st *stream) {
			if round > 0 {
				st.text("Queued.")
				return
			}
			st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": 5, "count": 2, "size": "1536x1536", "models": []string{radiancefake.ImageModel}}))
			st.end()
		},
	}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"draftBulkMin":10}`, nil, 200).Body.Close()
	path := ask(t, f)
	until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
	if got := read(t, f, path); got.Conversation.Waiting != "Writing prompts · 1 of 5" || !strings.Contains(got.Messages[len(got.Messages)-1].Content, `"jobs":[{`) {
		t.Fatalf("the thread while the rest are written: %+v", got)
	}
	close(first)
	got := settled(t, f, path)
	if len(got.Messages) != 4 || strings.Contains(got.Messages[2].Content, "unfinished") {
		t.Fatalf("the call should have one whole result: %+v", got.Messages)
	}
	jobs := jobsOf(t, f)
	if queued := promptsOf(jobs); len(slices.Compact(slices.Sorted(slices.Values(queued)))) != 5 {
		t.Fatalf("queued %q", queued)
	}
	for _, j := range jobs {
		if !j.Draft {
			t.Fatalf("part of a bulk run is no draft: %+v", jobs)
		}
	}
	until(t, "the run's name", func() bool { return jobsOf(t, f)[0].Title == "Named Run" })
	oneRun(t, jobsOf(t, f), "Named Run")
	if s.names != 1 {
		t.Fatalf("the run was named %d times", s.names)
	}
}

// A setting the tool refuses ends a batch before any scene is written, with the tool's words.
func TestChatChecksABatchsSettingsFirst(t *testing.T) {
	t.Parallel()
	results := make(chan string, 8)
	bad := []map[string]any{
		{"prompt": "People at work", "scenes": 4, "models": []string{"no-such-model"}},
		{"prompt": "People at work", "scenes": 60, "count": 1, "models": []string{radiancefake.ImageModel, radiancefake.ImageModel}},
		{"prompt": "People at work", "scenes": 4, "references": []int{99}},
	}
	s := &script{
		scene: func(int, <-chan struct{}) string { t.Error("a scene was written"); return pictures[0] },
		reply: func(round int, messages []said, st *stream) {
			if round > 0 {
				results <- lastResult(messages)
			}
			if round == len(bad) {
				st.text("It can't be made.")
				return
			}
			st.call(fmt.Sprint("call", round), generateArgs(bad[round]))
			st.end()
		},
	}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	settled(t, f, ask(t, f))
	for _, want := range []string{"no-such-model", "120 jobs", "reference"} {
		if got := <-results; !strings.Contains(got, `"error"`) || !strings.Contains(strings.ToLower(got), want) {
			t.Errorf("the model heard %q, want %q", got, want)
		}
	}
	if jobs := jobsOf(t, f); len(jobs) > 0 {
		t.Fatalf("queued %+v", jobs)
	}
}

// What has queued stays when the person stops a batch or sends a message into it; nothing more does,
// and the model hears which prompts are queued.
func TestChatStopsABatchPartway(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(*testing.T, apitest.Fixture, string){
		"stop": func(t *testing.T, f apitest.Fixture, path string) {
			apitest.Request(t, f, "POST", path+"/stop", "", nil, 202).Body.Close()
			settled(t, f, path)
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"What is queued?"}`, nil, 202).Body.Close()
		},
		"steer": func(t *testing.T, f apitest.Fixture, path string) {
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"At night instead","steer":true}`, nil, 202).Body.Close()
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			heard := make(chan string, 4)
			s := &script{
				scene: func(n int, end <-chan struct{}) string {
					if n > 0 {
						<-end
					}
					return pictures[n]
				},
				reply: func(round int, messages []said, st *stream) {
					if round > 0 {
						heard <- lastResult(messages)
						st.text("One is queued.")
						return
					}
					st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": 4, "title": "Work", "notes": "Work."}))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
			end(t, f, path)
			got := <-heard
			settled(t, f, path)
			if jobs := jobsOf(t, f); len(jobs) != 1 || !strings.Contains(got, jobs[0].Prompt) || !strings.Contains(got, "1 of its 4 prompts queued") {
				t.Fatalf("the model heard %s with %+v queued", got, jobs)
			}
			if steered := strings.Contains(got, "sent a message"); steered != (name == "steer") {
				t.Fatalf("the model heard %s", got)
			}
		})
	}
}

// A batch a restart cuts short carries on as the same run: the model hears what is queued, and a
// prompt it gives again anyway does not queue twice.
func TestChatNeverQueuesAPromptTwiceAfterARestart(t *testing.T) {
	t.Parallel()
	heard := make(chan string, 4)
	s := &script{
		scene: func(n int, end <-chan struct{}) string {
			if n > 0 {
				<-end
			}
			return pictures[n]
		},
		reply: func(round int, messages []said, st *stream) {
			switch round {
			case 0:
				st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": 3}))
				st.end()
			case 1:
				heard <- lastResult(messages)
				st.call("two", generateArgs(map[string]any{"prompts": pictures[:3], "repeat": true}))
				st.end()
			default:
				heard <- lastResult(messages)
				st.text("Queued.")
			}
		},
	}
	dir, url := t.TempDir(), s.serve(t)
	f := batchStudio(t, dir, url)
	path := ask(t, f)
	until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
	f.Stop()
	f = batchStudio(t, dir, url)
	if got := <-heard; !strings.Contains(got, "1 of its 3 prompts queued") || !strings.Contains(got, pictures[0]) {
		t.Fatalf("the resumed model heard %s", got)
	}
	if got := <-heard; !strings.Contains(got, "already queued") {
		t.Fatalf("a prompt given again was answered %s", got)
	}
	if got := settled(t, f, path); got.Conversation.Status != "idle" {
		t.Fatalf("the reply ended %+v", got.Conversation)
	}
	jobs := jobsOf(t, f)
	if got := promptsOf(jobs); !slices.Equal(got, pictures[:3]) {
		t.Fatalf("queued %q", got)
	}
	until(t, "the run's name", func() bool { return jobsOf(t, f)[0].Title == "Named Run" })
	oneRun(t, jobsOf(t, f), "Named Run")
}
