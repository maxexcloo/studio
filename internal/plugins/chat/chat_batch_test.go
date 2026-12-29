package chat_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"regexp"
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

// testGuide matches the prompting guides a test saves.
var testGuide = regexp.MustCompile(`Guide for [\w-]+`)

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
	// show writes the scene of an idea in place of scene, where a test gives it; again says the writer
	// was asked a second time.
	show func(idea string, again bool) string
	// reword rewords a prompt that repeats an earlier one.
	reword func(prompt string, end <-chan struct{}) string

	// plan is the reply naming an idea for each of several scenes, none unless a test gives it.
	plan func(system, request string, end <-chan struct{}) string

	mu             sync.Mutex
	rounds, scenes int
	names          int
	// drawn are the choices each scene was given, and guides the test guides its writer read.
	drawn, guides []string
	// planned are the instructions each plan was asked with, and shows the idea each scene was given.
	planned, shows []string
	// written are the messages each scene's writer was sent, on asked, the model it was asked as.
	// again is what each was told when asked a second time.
	written [][]said
	asked   []string
	again   []string
}

// stream is a scripted reply on its way.
type stream struct {
	w    http.ResponseWriter
	r    *http.Request
	done bool
	// whole leaves sending the pieces in one go to the reply, rather than sending each as it comes.
	whole bool
}

func (s *stream) chunk(delta map[string]any, finish string) {
	reason := any(nil)
	if finish != "" {
		reason, s.done = finish, true
	}
	data, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}}})
	fmt.Fprintf(s.w, "data: %s\n\n", data)
	if !s.whole {
		s.w.(http.Flusher).Flush()
	}
}

// held waits for the test to let the reply go on, and reports whether its request is still open.
func (s *stream) held(until <-chan struct{}) bool {
	select {
	case <-until:
		return true
	case <-s.r.Context().Done():
		return false
	}
}

// tell gives the test something its model heard, unless nobody waits for it and the request ends.
func tell[T any](s *stream, heard chan<- T, what T) {
	select {
	case heard <- what:
	case <-s.r.Context().Done():
	}
}

// hears waits for what the model heard as long as until does.
func hears[T any](t *testing.T, heard <-chan T) (what T) {
	t.Helper()
	select {
	case what = <-heard:
	case <-time.After(time.Minute):
		t.Fatal("waited for the model to be asked again")
	}
	return what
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

// leave ends the reply as Radiance does once its model makes way for another.
func (s *stream) leave() {
	s.chunk(map[string]any{}, "error")
	fmt.Fprint(s.w, `data: {"error":{"message":"this model is stopping or leaving its cards; send the request again","code":"server_overloaded"}}`+"\n\n")
}

func (s *script) serve(t *testing.T) string {
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(data))
		var body struct {
			Model    string
			Messages []said
		}
		if r.URL.Path != "/v1/chat/completions" || json.Unmarshal(data, &body) != nil || len(body.Messages) == 0 {
			fake.ServeHTTP(w, r)
			return
		}
		switch system := body.Messages[0].Content; {
		case strings.Contains(system, "nearly copy earlier ones"):
			reply, _ := json.Marshal(map[string][]string{"prompts": {s.reword(body.Messages[1].Content, r.Context().Done())}})
			apitest.ChatReply(w, string(reply))
		case strings.Contains(system, "ideas for pictures or clips"):
			s.mu.Lock()
			s.planned = append(s.planned, system)
			s.mu.Unlock()
			reply := `{"ideas":[]}`
			if s.plan != nil {
				reply = s.plan(system, body.Messages[1].Content, r.Context().Done())
			}
			apitest.ChatReply(w, reply)
		case strings.Contains(system, "for one picture or clip"):
			asked := body.Messages[1].Content
			_, shows, _ := strings.Cut(asked, "What this picture shows, which the prompt is written from: ")
			shows, _, _ = strings.Cut(shows, "\n")
			again := len(body.Messages) > 2
			if again {
				s.mu.Lock()
				s.again = append(s.again, body.Messages[3].Content)
				s.mu.Unlock()
				reply, _ := json.Marshal(map[string]string{"prompt": s.show(shows, again)})
				apitest.ChatReply(w, string(reply))
				return
			}
			s.mu.Lock()
			s.shows = append(s.shows, shows)
			s.written, s.asked = append(s.written, body.Messages), append(s.asked, r.Header.Get("Authorization")+" "+body.Model)
			n := s.scenes
			s.scenes++
			_, drawn, _ := strings.Cut(asked, "Drawn choices for this picture: ")
			drawn, _, _ = strings.Cut(drawn, "\n")
			s.drawn, s.guides = append(s.drawn, drawn), append(s.guides, strings.Join(testGuide.FindAllString(system, -1), " "))
			s.mu.Unlock()
			var prompt string
			if s.show != nil && shows != "" {
				prompt = s.show(shows, again)
			} else {
				prompt = s.scene(n, r.Context().Done())
			}
			reply, _ := json.Marshal(map[string]string{"prompt": prompt})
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

// until waits for something to hold, long enough for several calls under the race detector on a busy
// machine, where each can take seconds.
func until(t *testing.T, what string, holds func() bool) {
	t.Helper()
	for deadline := time.Now().Add(time.Minute); !holds(); time.Sleep(5 * time.Millisecond) {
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

// An open picture, alone or in a batch, is written by itself with a scene drawn for it; described ones
// queue as the chat's model wrote them, which is given no drawn scene.
func TestChatDrawsASceneForEachOpenPicture(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		call   map[string]any
		scenes int
		queued []string
	}{
		"open picture":       {map[string]any{"prompt": "Someone at work", "scenes": 1}, 1, pictures[:1]},
		"open batch":         {map[string]any{"prompt": "People at work", "scenes": 4}, 4, pictures[:4]},
		"described picture":  {map[string]any{"prompt": pictures[5]}, 0, pictures[5:]},
		"described pictures": {map[string]any{"prompts": pictures[3:]}, 0, pictures[3:]},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			asked := make(chan string, 1)
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, messages []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					asked <- messages[0].Content + messages[len(messages)-1].Content
					st.call("one", generateArgs(test.call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			if got := <-asked; !strings.Contains(got, "even for one picture, call generate with scenes") || strings.Contains(got, "; activity: ") {
				t.Errorf("the chat's model was sent %s", got)
			}
			queued := slices.Sorted(slices.Values(promptsOf(jobsOf(t, f))))
			if want := slices.Sorted(slices.Values(test.queued)); !slices.Equal(queued, want) {
				t.Errorf("queued %q, want %q", queued, want)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			drawn := slices.Compact(slices.Sorted(slices.Values(s.drawn)))
			if len(s.drawn) != test.scenes || len(drawn) != test.scenes ||
				slices.ContainsFunc(drawn, func(line string) bool {
					return !strings.HasPrefix(line, "place: ") || !strings.Contains(line, "; activity: ")
				}) {
				t.Errorf("the scenes drawn: %q", s.drawn)
			}
		})
	}
}

// What the plan and each writer are sent for a request: drawn places and activities only where they suit
// it, always as hints, and otherwise word to name what does.
func TestChatOffersOnlyChoicesThatSuitARequest(t *testing.T) {
	t.Parallel()
	const hint = "is only a hint: use it only where what is asked for would really happen"
	const spot, where, moment = "one particular spot in the place asked for", "a particular one where what is asked for really happens", "one particular moment of what is asked for"
	for request, test := range map[string]struct {
		scenes int
		// place and activity are what a writer is told where none is offered.
		place, activity string
	}{
		"Six different people at work":              {6, where, moment},
		"Someone cooking":                           {4, where, moment},
		"Friends playing sport":                     {4, where, moment},
		"Portraits on a beach":                      {4, spot, ""},
		"Dogs":                                      {6, where, moment},
		"A football match":                          {1, where, moment},
		"A football match, as the person asks":      {2, where, moment},
		"A portrait of a person":                    {4, "", ""},
		"A person, as a black and white photograph": {1, "", ""},
	} {
		t.Run(request, func(t *testing.T) {
			t.Parallel()
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(map[string]any{"prompt": request, "scenes": test.scenes}))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			s.mu.Lock()
			defer s.mu.Unlock()
			if len(s.drawn) != test.scenes || len(s.planned) != min(1, test.scenes-1) {
				t.Fatalf("planned %d times, drew %q", len(s.planned), s.drawn)
			}
			for _, system := range s.planned {
				if !strings.Contains(system, hint) || !strings.Contains(system, "Set each where that really happens.") ||
					!strings.Contains(system, "Only where it is for people") || !strings.Contains(system, "add nobody who isn't part of it") ||
					strings.Contains(system, "place: ") != (test.place == "") || strings.Contains(system, "activity: ") != (test.activity == "") {
					t.Errorf("the plan was asked with %s", system)
				}
			}
			for i, line := range s.drawn {
				// A writer told to keep "the same subject" can open with "the same woman".
				if !strings.Contains(s.written[i][0].Content, hint) || strings.Contains(s.written[i][0].Content, "the same subject") {
					t.Errorf("a writer was instructed %s", s.written[i][0].Content)
				}
				place, rest, _ := strings.Cut(strings.TrimPrefix(line, "place: "), "; activity: ")
				activity, _, _ := strings.Cut(rest, "; lighting: ")
				for _, part := range []struct{ got, own string }{{place, test.place}, {activity, test.activity}} {
					if part.own != "" && part.got != part.own || part.own == "" && strings.Count(part.got, ", or ") != 2 {
						t.Errorf("the writer was told %q", line)
					}
				}
			}
		})
	}
}

// A call for scenes that leaves its prompt out or empty is written from the person's own latest message,
// not from the words beside a tool's results; one that gives its prompt keeps it.
func TestChatTakesThePersonsWordsWhereScenesHaveNoPrompt(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		call map[string]any
		want string
	}{
		"empty": {map[string]any{"prompt": "", "scenes": 2}, "Dogs at the lake"},
		"blank": {map[string]any{"prompt": " ", "prompts": []string{""}, "scenes": 1}, "Dogs at the lake"},
		"none":  {map[string]any{"scenes": 1}, "Dogs at the lake"},
		"given": {map[string]any{"prompt": "Cats", "scenes": 1}, "Cats"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, _ []said, st *stream) {
					if round != 1 {
						st.text("Done.")
						return
					}
					st.call("one", generateArgs(test.call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			settled(t, f, path)
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"Dogs at the lake"}`, nil, 202).Body.Close()
			settled(t, f, path)
			if got := jobsOf(t, f); len(got) != test.call["scenes"] {
				t.Fatalf("queued %+v", got)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			for _, sent := range s.written {
				if !strings.HasPrefix(sent[1].Content, "What the person asks for, all of which the prompt keeps: "+test.want+"\n") {
					t.Errorf("a writer was asked %q", sent[1].Content)
				}
			}
		})
	}
}

// Several scenes are each written from an idea of their own, named together in one call that sees what
// was drawn; one without its idea keeps its drawn choices. A lone scene and a chat at low Variety
// make no such call.
func TestChatNamesAnIdeaForEachOfSeveralScenes(t *testing.T) {
	t.Parallel()
	ideas := []string{"a welder of 60 mends a trawler's hull in a dry dock", "a baker of 25 scores loaves in a cellar bakery", "a surveyor of 40 levels a tripod on a dam"}
	reply := func(ideas ...string) string {
		out, _ := json.Marshal(map[string][]string{"ideas": ideas})
		return string(out)
	}
	for name, test := range map[string]struct {
		scenes, plans int
		variety, plan string
		shows         []string
	}{
		"an idea each": {3, 1, "", reply(ideas...), ideas},
		"high variety": {3, 1, "high", reply(ideas...), ideas},
		"a spare one":  {2, 1, "", reply(ideas...), ideas[:2]},
		// One made lately, and one like another, make way for the spares.
		"like others":     {3, 1, "", reply("a glassblower turns a vase at noon", ideas[0], "a welder mends a trawler's hull at sea", ideas[1], ideas[2]), ideas},
		"too few":         {3, 1, "", reply(ideas[:2]...), append([]string{""}, ideas[:2]...)},
		"one given twice": {3, 1, "", reply(ideas[0], ideas[0], ideas[1]), append([]string{""}, ideas[:2]...)},
		"none":            {3, 1, "", reply(), []string{"", "", ""}},
		"no usable reply": {3, 2, "", "I can't.", []string{"", "", ""}},
		"a lone scene":    {1, 0, "", reply(ideas...), []string{""}},
		"a low variety":   {3, 0, "low", reply(ideas...), []string{"", "", ""}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s := &script{
				plan: func(_, request string, _ <-chan struct{}) string {
					if request != "People at work" {
						t.Errorf("the plan was asked for %q", request)
					}
					return test.plan
				},
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				show:  func(idea string, _ bool) string { return "Seen up close, " + idea + "." },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": test.scenes}))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			apitest.Exec(t, f, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,settings,title,created_at) VALUES (1,'image','a',1,1,0,'image/png','','m','{}','Glassblower at Noon',1)`)
			base := "/api/plugins/chat/conversations"
			path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
			if test.variety != "" {
				apitest.Request(t, f, "PUT", path, fmt.Sprintf(`{"variety":%q}`, test.variety), nil, 200).Body.Close()
			}
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"Pictures of people at work"}`, nil, 202).Body.Close()
			settled(t, f, path)
			if queued := jobsOf(t, f); len(queued) != test.scenes {
				t.Fatalf("queued %+v", queued)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if len(s.again) > 0 {
				t.Errorf("a prompt that follows its idea was asked for again: %q", s.again)
			}
			if len(s.planned) != test.plans {
				t.Fatalf("planned %d times, want %d", len(s.planned), test.plans)
			}
			for _, system := range s.planned {
				if !strings.Contains(system, "\n1. lighting: ") || strings.Contains(system, "Glassblower") ||
					!strings.Contains(system, fmt.Sprintf("Name %d ideas", test.scenes+2)) || !strings.Contains(system, "Anyone shown is an adult unless they ask otherwise.") {
					t.Errorf("the plan was asked with %s", system)
				}
			}
			if got, want := slices.Sorted(slices.Values(s.shows)), slices.Sorted(slices.Values(test.shows)); !slices.Equal(got, want) {
				t.Errorf("the scenes show %q, want %q", got, want)
			}
			for i, line := range s.drawn {
				if own := strings.Contains(line, "one particular moment"); own != (s.shows[i] == "" && test.variety != "low") || test.variety != "low" && !strings.Contains(line, "lighting: ") {
					t.Errorf("the writer of %q was told %q", s.shows[i], line)
				}
			}
		})
	}
}

// A message sent while the ideas are being named ends the batch before any scene is written.
func TestChatStopsABatchBeingPlanned(t *testing.T) {
	t.Parallel()
	planning := make(chan struct{})
	heard := make(chan string, 2)
	s := &script{
		plan: func(_, _ string, end <-chan struct{}) string {
			close(planning)
			<-end
			return ""
		},
		scene: func(int, <-chan struct{}) string { t.Error("a scene was written"); return pictures[0] },
		reply: func(round int, messages []said, st *stream) {
			if round > 0 {
				tell(st, heard, lastResult(messages))
				st.text("None is queued.")
				return
			}
			st.call("one", generateArgs(map[string]any{"prompt": "People at work", "scenes": 3}))
			st.end()
		},
	}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	path := ask(t, f)
	<-planning
	if got := read(t, f, path).Conversation.Waiting; got != "Writing prompts · 0 of 3" {
		t.Errorf("the thread while the ideas are named: %q", got)
	}
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"At night instead","steer":true}`, nil, 202).Body.Close()
	if got := hears(t, heard); !strings.Contains(got, `"error"`) {
		t.Errorf("the model heard %q", got)
	}
	settled(t, f, path)
	if jobs := jobsOf(t, f); len(jobs) > 0 {
		t.Fatalf("queued %+v", jobs)
	}
}

// A scene's writer reads the guide of the model its picture runs on, however the call chooses it.
func TestChatWritesScenesToTheGuideOfTheModelThatRuns(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		call         map[string]any
		model, guide string
	}{
		"account default": {nil, radiancefake.PoolModel, radiancefake.PoolModel},
		"kind":            {map[string]any{"kind": "video"}, radiancefake.FramesVideoModel, "ltx2"},
		"model by name":   {map[string]any{"models": []string{"Fixture Inpaint"}}, radiancefake.InpaintModel, radiancefake.InpaintModel},
		"recipe":          {map[string]any{"recipe": "ink"}, radiancefake.InpaintModel, radiancefake.InpaintModel},
		"tier":            {map[string]any{"tier": "quality"}, radiancefake.ImageModel, "sdxl"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			call := map[string]any{"prompt": "Someone at work", "scenes": 1}
			maps.Copy(call, test.call)
			s := &script{
				scene: func(n int, _ <-chan struct{}) string { return pictures[n] },
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", generateArgs(call))
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			for _, kin := range []string{"sdxl", "ltx2", radiancefake.InpaintModel, radiancefake.PoolModel} {
				apitest.Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides',?1,?1,'',json_object('instruction','Guide for '||?1),0,1)
					ON CONFLICT DO UPDATE SET data=excluded.data`, kin)
			}
			apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"imageModel":%q,"videoModel":%q}`, radiancefake.PoolModel, radiancefake.FramesVideoModel), nil, 200).Body.Close()
			apitest.Request(t, f, "PUT", "/api/library/recipes", fmt.Sprintf(`{"name":"Ink","kind":"image","model":%q,"settings":{}}`, radiancefake.InpaintModel), nil, 200).Body.Close()
			settled(t, f, ask(t, f))
			jobs := jobsOf(t, f)
			if len(jobs) != 1 || jobs[0].Model != test.model {
				t.Fatalf("queued %+v, want one on %s", jobs, test.model)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if want := []string{"Guide for " + test.guide}; !slices.Equal(s.guides, want) {
				t.Errorf("the scene's writer read %q, want %q", s.guides, want)
			}
		})
	}
}

// A first batch's prompt that repeats one before it is reworded, while those that pass, though they open
// alike, queue at once, whether the call queues as it streams or once it is whole.
func TestChatRewordsAFirstBatchsRepeats(t *testing.T) {
	t.Parallel()
	const alike = "A quiet candid portrait of a"
	given := []string{
		alike + " welder lifting her mask beside a half-built boat.",
		alike + " welder raising her mask beside a half-finished boat.",
		alike + " postman sheltering from hail under a chapel porch.",
	}
	reworded := "A welder in a leather apron eats lunch on a slipway, sparks still glowing on the steel behind her."
	for name, before := range map[string]string{"streaming": opening("", 3), "whole": `{"prompts":[`} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			release := make(chan struct{})
			s := &script{
				reword: func(prompt string, end <-chan struct{}) string {
					if prompt != "["+quoted(given[1])+"]" {
						t.Errorf("reworded %q", prompt)
					}
					select {
					case <-release:
					case <-end:
					}
					return reworded
				},
				reply: func(round int, _ []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					st.call("one", before, quoted(given[0])+",", quoted(given[1])+",", quoted(given[2])+"]}")
					st.end()
				},
			}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			until(t, "the pictures that pass to queue", func() bool { return len(jobsOf(t, f)) == 2 })
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, []string{given[0], given[2]}) {
				t.Errorf("queued first %q", got)
			}
			close(release)
			settled(t, f, path)
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, []string{given[0], given[2], reworded}) {
				t.Errorf("queued %q", got)
			}
		})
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
						tell(st, heard, lastResult(messages))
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
			got := hears(t, heard)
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
				tell(st, heard, lastResult(messages))
				st.call("two", generateArgs(map[string]any{"prompts": pictures[:3], "repeat": true}))
				st.end()
			default:
				tell(st, heard, lastResult(messages))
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
	if got := hears(t, heard); !strings.Contains(got, "1 of its 3 prompts queued") || !strings.Contains(got, pictures[0]) {
		t.Fatalf("the resumed model heard %s", got)
	}
	if got := hears(t, heard); !strings.Contains(got, "already queued") {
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

// opening is a generate call's settings, total last, up to where its prompts start.
func opening(settings string, total int) string {
	return fmt.Sprintf(`{%s"total":%d,"prompts":[`, settings, total)
}

func quoted(prompt string) string {
	raw, _ := json.Marshal(prompt)
	return string(raw)
}

// A prompt the chat's model writes itself queues while the model still writes the next, as one run,
// and the finished call takes the place of what the thread showed of it.
func TestChatQueuesPromptsAsTheyStream(t *testing.T) {
	t.Parallel()
	next := make(chan struct{})
	s := &script{reply: func(round int, _ []said, st *stream) {
		if round > 0 {
			st.text("Queued.")
			return
		}
		st.chunk(map[string]any{"content": "Here goes."}, "")
		st.call("one", opening(`"count":1,`, 3), quoted(pictures[0]), ","+quoted(pictures[1])[:12])
		if !st.held(next) {
			return
		}
		st.more(quoted(pictures[1])[12:] + "," + quoted(pictures[2]) + "]}")
		st.end()
	}}
	f := batchStudio(t, t.TempDir(), s.serve(t))
	path := ask(t, f)
	until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
	until(t, "the card", func() bool { return len(read(t, f, path).Messages) == 3 })
	got := read(t, f, path)
	if call := got.Messages[1]; got.Conversation.Waiting != "Writing prompts · 1 of 3" || call.Content != "Here goes." || !strings.Contains(call.Calls[0].Function.Arguments, pictures[0]) {
		t.Fatalf("the thread while the rest are written: %+v", got)
	}
	close(next)
	got = settled(t, f, path)
	if len(got.Messages) != 4 || got.Messages[1].Content != "Here goes." || !strings.Contains(got.Messages[1].Calls[0].Function.Arguments, pictures[2]) || strings.Contains(got.Messages[2].Content, "unfinished") {
		t.Fatalf("the finished thread: %+v", got.Messages)
	}
	if queued := promptsOf(jobsOf(t, f)); !slices.Equal(queued, pictures[:3]) {
		t.Fatalf("queued %q", queued)
	}
	until(t, "the run's name", func() bool { return jobsOf(t, f)[0].Title == "Named Run" })
	oneRun(t, jobsOf(t, f), "Named Run")
	if s.names != 1 {
		t.Fatalf("the run was named %d times", s.names)
	}
}

// Titles name a call's results and never split it: its prompts are one set, named by its title or else
// by Studio, and one group for each model.
func TestChatKeepsAPromptsTitleToItsResult(t *testing.T) {
	t.Parallel()
	models := []string{radiancefake.ImageModel, radiancefake.InpaintModel}
	titles := []string{"One", "Two", "Three", "Four", "Five", "Six"}[:len(pictures)]
	for title, want := range map[string]string{"At Work": "At Work", "": "Named Run"} {
		t.Run(want, func(t *testing.T) {
			t.Parallel()
			call := map[string]any{"prompts": pictures, "titles": titles, "models": models, "count": 1, "enhance": "off"}
			if title != "" {
				call["title"] = title
			}
			s := &script{reply: func(round int, _ []said, st *stream) {
				if round > 0 {
					st.text("Queued.")
					return
				}
				st.call("one", generateArgs(call))
				st.end()
			}}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			settled(t, f, ask(t, f))
			until(t, "the run's name", func() bool { jobs := jobsOf(t, f); return len(jobs) > 0 && jobs[0].Title == want })
			byModel := map[string][]queuedJob{}
			for _, j := range jobsOf(t, f) {
				byModel[j.Model] = append(byModel[j.Model], j)
			}
			for _, model := range models {
				if got := promptsOf(byModel[model]); !slices.Equal(got, pictures) {
					t.Fatalf("%s queued %q", model, got)
				}
				oneRun(t, byModel[model], want)
			}
			if a, b := byModel[models[0]][0], byModel[models[1]][0]; a.Set != b.Set || a.Group == b.Group {
				t.Fatalf("want one set and a group for each model: %+v %+v", a, b)
			}
			var named int
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				return tx.QueryRowContext(t.Context(), "SELECT count(DISTINCT result_title) FROM jobs WHERE result_title<>''").Scan(&named)
			}); err != nil || named != len(titles) {
				t.Fatalf("%d results have their prompt's title, want %d: %v", named, len(titles), err)
			}
		})
	}
}

// A call whose settings are refused, don't all come before its prompts or only try it out queues
// nothing while it streams.
func TestChatQueuesNothingEarlyWithoutItsSettings(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		before, after string
		heard         string
		queued        int
	}{
		"no total":      {before: `{"count":1,"prompts":[`, after: `]}`, heard: `"jobs"`, queued: 2},
		"settings last": {before: `{"prompts":[`, after: `],"total":2,"count":1,"title":"Work","notes":"Work."}`, heard: `"jobs"`, queued: 2},
		"unknown model": {before: opening(`"models":["no-such-model"],`, 2), after: `]}`, heard: "no-such-model"},
		"dry run":       {before: opening(`"dry_run":true,`, 2), after: `]}`, heard: `"dryRun"`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			next, heard := make(chan struct{}), make(chan string, 1)
			s := &script{reply: func(round int, messages []said, st *stream) {
				if round > 0 {
					tell(st, heard, lastResult(messages))
					st.text("Done.")
					return
				}
				st.call("one", test.before, quoted(pictures[0])+",")
				if !st.held(next) {
					return
				}
				st.more(quoted(pictures[1]) + test.after)
				st.end()
			}}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			until(t, "the first prompt", func() bool { return strings.HasPrefix(read(t, f, path).Conversation.Waiting, "Writing prompts · 1") })
			time.Sleep(50 * time.Millisecond)
			if jobs := jobsOf(t, f); len(jobs) > 0 {
				t.Errorf("queued early: %+v", jobs)
			}
			close(next)
			if got := hears(t, heard); !strings.Contains(got, test.heard) {
				t.Errorf("the model heard %s", got)
			}
			settled(t, f, path)
			if jobs := jobsOf(t, f); len(jobs) != test.queued {
				t.Errorf("queued %+v", jobs)
			}
		})
	}
}

// A setting given after prompts that have queued can't reach them, so nothing more queues and the
// model hears which run without it; a title given late still names the run.
func TestChatHearsOfSettingsAfterItsPrompts(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		after, heard, title string
	}{
		"setting": {`],"aspect":"16:9"}`, "gave aspect after its prompts", "Named Run"},
		"title":   {`],"title":"Working Lives","notes":"People at work."}`, `"jobs"`, "Working Lives"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			next, heard := make(chan struct{}), make(chan string, 1)
			s := &script{reply: func(round int, messages []said, st *stream) {
				if round > 0 {
					tell(st, heard, lastResult(messages))
					st.text("Done.")
					return
				}
				st.call("one", opening("", 2), quoted(pictures[0])+",", quoted(pictures[1]))
				if !st.held(next) {
					return
				}
				st.more(test.after)
				st.end()
			}}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			until(t, "both pictures to queue", func() bool { return len(jobsOf(t, f)) == 2 })
			close(next)
			if got := hears(t, heard); !strings.Contains(got, test.heard) {
				t.Errorf("the model heard %s", got)
			}
			settled(t, f, path)
			until(t, "the run's name", func() bool { return jobsOf(t, f)[0].Title == test.title })
			oneRun(t, jobsOf(t, f), test.title)
		})
	}
}

// A streamed call cut short by a dropped connection, its model making way for another or a restart never queues a prompt twice, even when the model gives them all again.
func TestChatNeverQueuesAStreamedPromptTwice(t *testing.T) {
	t.Parallel()
	again := func(id string, st *stream) {
		st.call(id, opening(`"repeat":true,`, 3), quoted(pictures[0])+",", quoted(pictures[1])+",", quoted(pictures[2])+"]}")
		st.end()
	}
	for name, test := range map[string]struct {
		// act cuts the first reply short in place of its connection dropping.
		act func(t *testing.T, f *apitest.Fixture, dir, url string)
		// leaves ends it as Radiance does for a model that makes way for another.
		leaves bool
	}{
		"dropped":  {},
		"made way": {leaves: true},
		"restarted": {act: func(t *testing.T, f *apitest.Fixture, dir, url string) {
			f.Stop()
			*f = batchStudio(t, dir, url)
		}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			cut, heard := make(chan struct{}), make(chan string, 4)
			s := &script{reply: func(round int, messages []said, st *stream) {
				switch round {
				case 0:
					st.call("one", opening("", 3), quoted(pictures[0])+",", quoted(pictures[1])[:9])
					if st.held(cut) && test.leaves {
						st.leave()
					}
				case 1:
					tell(st, heard, lastResult(messages))
					again("two", st)
				default:
					tell(st, heard, lastResult(messages))
					st.text("Queued.")
				}
			}}
			dir, url := t.TempDir(), s.serve(t)
			f := batchStudio(t, dir, url)
			path := ask(t, f)
			until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
			if test.act != nil {
				test.act(t, &f, dir, url)
			} else {
				close(cut)
			}
			if got := hears(t, heard); !strings.Contains(got, "1 of its prompts queued") || !strings.Contains(got, pictures[0]) {
				t.Fatalf("the model heard %s", got)
			}
			if got := hears(t, heard); !strings.Contains(got, "already queued") {
				t.Fatalf("a prompt given again was answered %s", got)
			}
			if got := settled(t, f, path); got.Conversation.Status != "idle" {
				t.Fatalf("the reply ended %+v", got.Conversation)
			}
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, pictures[:3]) {
				t.Fatalf("queued %q", got)
			}
			until(t, "the run's name", func() bool { return jobsOf(t, f)[0].Title == "Named Run" })
			oneRun(t, jobsOf(t, f), "Named Run")
		})
	}
}

// Stopping or steering a reply while it writes prompts keeps what has queued and queues no more; a
// message is read at once, without waiting for the rest.
func TestChatStopsAStreamedBatchPartway(t *testing.T) {
	t.Parallel()
	for name, send := range map[string]string{"stop": "", "steer": `{"content":"At night instead","steer":true}`} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			heard := make(chan []said, 4)
			s := &script{reply: func(round int, messages []said, st *stream) {
				if round > 0 {
					tell(st, heard, messages)
					st.text("One is queued.")
					return
				}
				st.call("one", opening("", 3), quoted(pictures[0])+",", quoted(pictures[1])[:9])
				<-st.r.Context().Done()
			}}
			f := batchStudio(t, t.TempDir(), s.serve(t))
			path := ask(t, f)
			until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
			if send == "" {
				apitest.Request(t, f, "POST", path+"/stop", "", nil, 202).Body.Close()
				settled(t, f, path)
				send = `{"content":"What is queued?"}`
			}
			apitest.Request(t, f, "POST", path+"/messages", send, nil, 202).Body.Close()
			got := hears(t, heard)
			settled(t, f, path)
			if result := lastResult(got); !strings.Contains(result, "1 of its prompts queued") || strings.Contains(result, "sent a message") != (name == "steer") {
				t.Errorf("the model heard %s", result)
			}
			if last := got[len(got)-1]; last.Role != "user" {
				t.Errorf("the model was last sent %+v", last)
			}
			if jobs := jobsOf(t, f); !slices.Equal(promptsOf(jobs), pictures[:1]) {
				t.Errorf("queued %+v", jobs)
			}
		})
	}
}

// cloudChat stands in for the Cloud plugin's chat models.
type cloudChat plugin.Cloud

func (c cloudChat) Configure(plugin.Services, map[string]any) (plugin.Contribution, error) {
	cloud := plugin.Cloud(c)
	return plugin.Contribution{Cloud: &cloud}, nil
}

// A gateway that sends a request again after some of its reply has streamed, as one does without a
// setting the model refuses, gets no second batch from the same words, however much of the new reply arrives at once.
func TestChatQueuesNothingFromAReplySentAgain(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		id string
		// piece sends the call's arguments with its ID, in one piece.
		piece bool
	}{
		"same call":              {id: "one"},
		"same call in one piece": {id: "one", piece: true},
		"another call":           {id: "other"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			queued, heard := make(chan struct{}), make(chan string, 1)
			s := &script{reply: func(round int, messages []said, st *stream) {
				switch round {
				case 0:
					st.call("one", opening("", 3), quoted(pictures[0])+",")
					st.held(queued)
				case 1:
					st.whole = true
					pieces := []string{opening("", 3), quoted(pictures[3]) + ",", quoted(pictures[4]) + ",", quoted(pictures[5]) + "]}"}
					if test.piece {
						st.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": test.id, "type": "function",
							"function": map[string]string{"name": "generate", "arguments": strings.Join(pieces, "")}}}}, "")
					} else {
						st.call(test.id, pieces...)
					}
					// Studio ends the reply on seeing it start again, so it has as long to queue more of it here.
					st.w.(http.Flusher).Flush()
					select {
					case <-st.r.Context().Done():
					case <-time.After(300 * time.Millisecond):
					}
					st.end()
				default:
					tell(st, heard, lastResult(messages))
					st.text("One is queued.")
				}
			}}
			url := s.serve(t)
			gateway := radiance.NewGateway(url, "")
			talker := radiance.Model{ID: "cloud/talker"}
			talker.Capabilities.Chat, talker.Capabilities.Tools = true, true
			var once sync.Once
			cloud := cloudChat{
				Kind:   func(string) string { return "" },
				Models: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{talker}, nil },
				Converse: func(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (reply radiance.ChatMessage, err error) {
					send := func() { reply, err = gateway.Chat(ctx, model, messages, tools, delta) }
					send()
					if err != nil {
						once.Do(send)
					}
					return reply, err
				},
			}
			f := apitest.PluginStudio(t, url, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud, "library": library.Plugin{}},
				map[string]config.Plugin{"chat": {Enabled: true}, "cloud": {Enabled: true}})
			base := "/api/plugins/chat/conversations"
			path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"cloud/talker"}`, nil, 201)).ID
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"Pictures of people at work"}`, nil, 202).Body.Close()
			until(t, "the first picture to queue", func() bool { return len(jobsOf(t, f)) == 1 })
			close(queued)
			if got := hears(t, heard); !strings.Contains(got, "1 of its prompts queued") || !strings.Contains(got, pictures[0]) {
				t.Errorf("the model heard %s", got)
			}
			settled(t, f, path)
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, pictures[:1]) {
				t.Errorf("queued %q", got)
			}
		})
	}
}
