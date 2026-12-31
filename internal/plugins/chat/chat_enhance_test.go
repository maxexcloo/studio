package chat_test

import (
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/database"
)

// guidedStudio has a prompting guide for each of two image models, the first the account's default.
func guidedStudio(t *testing.T, s *script) apitest.Fixture {
	t.Helper()
	f := batchStudio(t, t.TempDir(), s.serve(t))
	for _, kin := range []string{"sdxl", radiancefake.InpaintModel} {
		apitest.Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides',?1,?1,'',json_object('instruction','Guide for '||?1),0,1)
			ON CONFLICT DO UPDATE SET data=excluded.data`, kin)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", fmt.Sprintf(`{"imageModel":%q}`, radiancefake.ImageModel), nil, 200).Body.Close()
	return f
}

// A chat follows guides as the account does until it chooses for itself. With Follow Guides off its model
// is given no guide and nothing adapts its prompts to one, and its jobs keep the guide's negative prompt.
func TestAChatFollowsGuidesOnlyWhereItsSettingsSay(t *testing.T) {
	t.Parallel()
	const off, on = `{"enhanceAddOns":[]}`, `{"enhanceAddOns":["guides"]}`
	for name, test := range map[string]struct {
		account, chat string
		call          map[string]any
		follows       bool
		// enhance is the other model's job's level, and addOns what every job runs with.
		enhance, addOns string
	}{
		"never chosen":                       {follows: true, enhance: "guides"},
		"account off":                        {account: off, addOns: `["guide-negative"]`},
		"chat off":                           {chat: off, addOns: `["guide-negative"]`},
		"chat on, account off":               {account: off, chat: on, follows: true, enhance: "guides"},
		"negatives alone":                    {chat: `{"enhanceAddOns":["guides","negative"]}`, follows: true, enhance: "guides"},
		"chat off, asked for":                {chat: off, call: map[string]any{"enhance": "guides"}, enhance: "guides"},
		"chat off, asked for with negatives": {chat: off, call: map[string]any{"enhance_add_ons": []string{"guides", "negative"}}, enhance: "guides"},
		"chat on, only negatives asked for":  {call: map[string]any{"enhance_add_ons": []string{"negative"}}, follows: true, addOns: `["guide-negative"]`},
		"chat off, add-on asked for":         {chat: off, call: map[string]any{"enhance_add_ons": []string{"guides"}}, enhance: "guides", addOns: `["guides"]`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var system string
			s := &script{}
			s.reply = func(round int, sent []said, st *stream) {
				if round > 0 {
					st.text("Queued.")
					return
				}
				s.mu.Lock()
				system = sent[0].Content
				s.mu.Unlock()
				call := map[string]any{"prompt": pictures[0], "models": []string{radiancefake.InpaintModel, radiancefake.ImageModel}}
				for k, v := range test.call {
					call[k] = v
				}
				st.call("one", generateArgs(call))
				st.end()
			}
			f := guidedStudio(t, s)
			if test.account != "" {
				apitest.Request(t, f, "PATCH", "/api/preferences", test.account, nil, 200).Body.Close()
			}
			const base = "/api/plugins/chat/conversations"
			path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
			if test.chat != "" {
				apitest.Request(t, f, "PUT", path, test.chat, nil, 200).Body.Close()
			}
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"A picture"}`, nil, 202).Body.Close()
			settled(t, f, path)
			s.mu.Lock()
			defer s.mu.Unlock()
			if got := strings.Contains(system, "Guide for sdxl"); got != test.follows || strings.Contains(system, "Follow Guides turned off") == test.follows {
				t.Errorf("the model given its guide: %v, want %v, in %q", got, test.follows, system)
			}
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				var enhance, addOns string
				err := tx.QueryRowContext(t.Context(), "SELECT enhance,coalesce(enhance_add_ons,'') FROM jobs WHERE model=?", radiancefake.InpaintModel).Scan(&enhance, &addOns)
				if enhance != test.enhance || addOns != test.addOns {
					t.Errorf("queued with %q and %q, want %q and %q", enhance, addOns, test.enhance, test.addOns)
				}
				return err
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// Chat changes its chat's Enhance when asked, and the rest of the same reply is written by it.
func TestChatChangesItsOwnEnhance(t *testing.T) {
	t.Parallel()
	var systems, heard []string
	s := &script{}
	s.reply = func(round int, sent []said, st *stream) {
		s.mu.Lock()
		defer s.mu.Unlock()
		systems, heard = append(systems, sent[0].Content), append(heard, lastResult(sent))
		if round == 4 {
			st.text("As it was.")
			return
		}
		st.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprint(round), "type": "function",
			"function": map[string]string{"name": "chat_enhance", "arguments": []string{`{}`, `{"level":"improve:gone"}`, `{"level":"improve:tidy","add_ons":[]}`, `{"use_default":true}`}[round]}}}}, "")
		st.end()
	}
	f := guidedStudio(t, s)
	path := ask(t, f)
	settled(t, f, path)
	s.mu.Lock()
	defer s.mu.Unlock()
	if want := []string{"", `{"add_ons":["guides"],"default":true,"level":"off"}`, `{"error":"No improve style has the ID improve:gone; library lists them"}`,
		`{"add_ons":[],"default":false,"level":"improve:tidy"}`, `{"add_ons":["guides"],"default":true,"level":"off"}`}; !slices.Equal(heard, want) {
		t.Errorf("heard %q, want %q", heard, want)
	}
	for i, on := range []bool{false, false, false, true, false} {
		if len(systems) != 5 || strings.Contains(systems[i], "Guide for sdxl") == on || strings.Contains(systems[i], "Enhance turned on") != on {
			t.Fatalf("round %d was briefed %q", i, systems)
		}
	}
}

// addOnsOf is a chat's own Enhance add-ons as a request answers.
func addOnsOf(t *testing.T, f apitest.Fixture, method, path, body string, status int) *[]string {
	t.Helper()
	type chat struct{ EnhanceAddOns *[]string }
	out := apitest.ReadJSON[struct {
		chat
		Conversation chat
	}](t, apitest.Request(t, f, method, path, body, nil, status))
	if method == "GET" {
		return out.Conversation.EnhanceAddOns
	}
	return out.EnhanceAddOns
}

// A chat's own add-ons are kept by other changes and its forks, set by a preset, and dropped for the
// account's by Use Default or a preset that says nothing of them.
func TestAChatsAddOnsAreItsOwn(t *testing.T) {
	t.Parallel()
	f := guidedStudio(t, &script{reply: func(_ int, _ []said, st *stream) { st.text("Yes.") }})
	const base = "/api/plugins/chat/conversations"
	path := ask(t, f)
	first := settled(t, f, path).Messages
	want := func(method, path, body string, status int, want ...string) {
		t.Helper()
		got := addOnsOf(t, f, method, path, body, status)
		if (got == nil) != (want == nil) || got != nil && !slices.Equal(*got, want) {
			t.Errorf("%s %s has %v, want %v", method, body, got, want)
		}
	}
	none := []string{}
	want("GET", path, "", 200)
	want("PUT", path, `{"enhanceAddOns":[]}`, 200, none...)
	want("PUT", path, `{"variety":"low"}`, 200, none...)
	if len(first) == 0 {
		t.Fatal("the chat has no messages")
	}
	var message int64
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT min(id) FROM chat_messages").Scan(&message)
	}); err != nil {
		t.Fatal(err)
	}
	want("POST", path+"/fork", fmt.Sprintf(`{"messageId":%d}`, message), 201, none...)
	want("PUT", path, `{"enhanceDefault":true}`, 200)
	apitest.Request(t, f, "PUT", path, `{"enhanceAddOns":[""]}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatPresets":[{"name":"Free","model":"fixture-chat","enhanceAddOns":[]},{"name":"Plain","model":"fixture-chat"}]}`, nil, 200).Body.Close()
	want("POST", base, `{"model":"preset:own:Free"}`, 201, none...)
	want("PUT", path, `{"model":"preset:own:Free"}`, 200, none...)
	want("PUT", path, `{"model":"preset:own:Plain"}`, 200)
	want("POST", base, `{"model":"fixture-chat","enhanceAddOns":["guides"]}`, 201, "guides")
}

// With a level on, a call's prompts are rewritten together before any queues, by the chat's level and
// add-ons, and each keeps its steps. What the call asks for goes before the chat's own.
func TestAChatsEnhanceRewritesItsBatchTogether(t *testing.T) {
	t.Parallel()
	const creative = `{"enhance":"improve:creative","enhanceAddOns":["guides","negative"]}`
	for name, test := range map[string]struct {
		chat     string
		call     map[string]any
		rewrites int
		guided   bool
		negative string
		// told is whether the chat's model hears that Studio rewrites its prompts.
		told bool
	}{
		"off":              {chat: `{"enhanceAddOns":["guides"]}`},
		"on":               {chat: creative, rewrites: 1, guided: true, negative: "blur", told: true},
		"without guides":   {chat: `{"enhance":"improve:tidy","enhanceAddOns":[]}`, rewrites: 1, told: true},
		"off for one call": {chat: creative, call: map[string]any{"enhance": "off"}, told: true},
		"on for one call":  {call: map[string]any{"enhance": "improve:tidy"}, rewrites: 1, guided: true},
		"a style gone":     {chat: `{"enhance":"improve:gone"}`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var asked []string
			told := false
			s := &script{
				reply: func(round int, sent []said, st *stream) {
					if round > 0 {
						st.text("Queued.")
						return
					}
					told = strings.Contains(sent[0].Content, "Enhance turned on")
					call := map[string]any{"total": 3, "prompts": pictures[:3]}
					for k, v := range test.call {
						call[k] = v
					}
					st.call("one", generateArgs(call))
					st.end()
				},
				enhance: func(system string, prompts []string) []map[string]string {
					asked = append(asked, system)
					var out []map[string]string
					for _, p := range prompts {
						out = append(out, map[string]string{"text": "Better: " + p, "negative": "blur"})
					}
					return out
				},
			}
			f := guidedStudio(t, s)
			// At a guidance scale above 1 the model applies a negative prompt.
			if err := records.Import(t.Context(), f.DB, []records.Entry{{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4}}`)}}); err != nil {
				t.Fatal(err)
			}
			const base = "/api/plugins/chat/conversations"
			path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
			if test.chat != "" {
				apitest.Request(t, f, "PUT", path, test.chat, nil, 200).Body.Close()
			}
			apitest.Request(t, f, "POST", path+"/messages", `{"content":"Three pictures of people at work"}`, nil, 202).Body.Close()
			settled(t, f, path)
			if told != test.told {
				t.Errorf("its model told Enhance is on: %v, want %v", told, test.told)
			}
			if len(asked) != test.rewrites {
				t.Fatalf("rewritten %d times, want %d", len(asked), test.rewrites)
			}
			if test.rewrites > 0 && (strings.Contains(asked[0], "Guide for sdxl") != test.guided || !strings.Contains(asked[0], "Three pictures of people at work")) {
				t.Errorf("asked with %q", asked[0])
			}
			want := slices.Clone(pictures[:3])
			for i := range want {
				if test.rewrites > 0 {
					want[i] = "Better: " + want[i]
				}
			}
			if got := promptsOf(jobsOf(t, f)); !slices.Equal(got, want) {
				t.Errorf("queued %q, want %q", got, want)
			}
			if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
				var id int64
				var enhance, negative string
				if err := tx.QueryRowContext(t.Context(), "SELECT id,enhance,coalesce(negative_prompt,'') FROM jobs ORDER BY id LIMIT 1").Scan(&id, &enhance, &negative); err != nil {
					return err
				}
				if enhance != "" || negative != test.negative {
					t.Errorf("queued at level %q with negative %q, want none and %q", enhance, negative, test.negative)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			h, err := f.DB.Jobs.JobPromptHistory(t.Context(), 1, jobIDs(t, f)[0])
			if err != nil {
				t.Fatal(err)
			}
			var steps []string
			for _, step := range h.Before() {
				steps = append(steps, string(step.Step)+"|"+step.Prompt+"|"+step.Negative)
			}
			history := []string{"chat|" + pictures[0] + "|"}
			if test.rewrites > 0 {
				history = append(history, "enhanced|"+want[0]+"|")
			}
			if test.negative != "" {
				history = append(history, "negative|"+want[0]+"|"+test.negative)
			}
			if !slices.Equal(steps, history) {
				t.Errorf("took %q, want %q", steps, history)
			}
		})
	}
}

// Prompts that can't be rewritten don't queue as they were: the model hears why.
func TestABatchThatCantBeEnhancedQueuesNothing(t *testing.T) {
	t.Parallel()
	var heard string
	s := &script{
		reply: func(round int, sent []said, st *stream) {
			if round > 0 {
				heard = lastResult(sent)
				st.text("It could not be done.")
				return
			}
			st.call("one", generateArgs(map[string]any{"total": 2, "prompts": pictures[:2]}))
			st.end()
		},
		enhance: func(string, []string) []map[string]string { return nil },
	}
	f := guidedStudio(t, s)
	const base = "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat","enhance":"improve:tidy"}`, nil, 201)).ID
	apitest.Request(t, f, "POST", path+"/messages", `{"content":"Two pictures"}`, nil, 202).Body.Close()
	settled(t, f, path)
	if jobs := jobsOf(t, f); len(jobs) != 0 || !strings.Contains(heard, "turn Enhance off") {
		t.Errorf("queued %v, and the model heard %q", jobs, heard)
	}
}

func jobIDs(t *testing.T, f apitest.Fixture) (ids []int64) {
	t.Helper()
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(t.Context(), "SELECT id FROM jobs ORDER BY id")
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return ids
}

// A call run again from its card is rewritten to what the person had said by then, and not since.
func TestACallRunAgainIsEnhancedToItsOwnMessages(t *testing.T) {
	t.Parallel()
	s := &script{}
	var asked []string
	s.reply = func(round int, _ []said, st *stream) {
		if round > 0 {
			st.text("Done.")
			return
		}
		st.call("one", generateArgs(map[string]any{"total": 2, "prompts": pictures[:2]}))
		st.end()
	}
	s.enhance = func(system string, prompts []string) []map[string]string {
		s.mu.Lock()
		defer s.mu.Unlock()
		asked = append(asked, system)
		var out []map[string]string
		for _, p := range prompts {
			out = append(out, map[string]string{"text": "Better: " + p})
		}
		return out
	}
	f := guidedStudio(t, s)
	const base = "/api/plugins/chat/conversations"
	path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat","enhance":"improve:tidy"}`, nil, 201)).ID
	for _, message := range []string{"Two pictures at dawn", "Winter next time"} {
		apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":%q}`, message), nil, 202).Body.Close()
		settled(t, f, path)
	}
	apitest.Request(t, f, "POST", path+"/calls/one/run", `{}`, nil, 202).Body.Close()
	settled(t, f, path)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(asked) != 2 || !strings.Contains(asked[1], "Two pictures at dawn") || strings.Contains(asked[1], "Winter next time") {
		t.Errorf("rewritten with %q", asked)
	}
}

// What a person changes while a reply runs stays, where the reply changes something else.
func TestChatKeepsAnEnhanceChangedDuringItsReply(t *testing.T) {
	t.Parallel()
	var f apitest.Fixture
	path := make(chan string, 1)
	s := &script{reply: func(round int, _ []said, st *stream) {
		if round > 0 {
			st.text("Done.")
			return
		}
		apitest.Request(t, f, "PUT", <-path, `{"enhance":"improve:creative"}`, nil, 200).Body.Close()
		st.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "one", "type": "function",
			"function": map[string]string{"name": "chat_enhance", "arguments": `{"add_ons":["negative"]}`}}}}, "")
		st.end()
	}}
	f = guidedStudio(t, s)
	at := ask(t, f)
	path <- at
	settled(t, f, at)
	got := apitest.ReadJSON[struct {
		Conversation struct {
			Enhance       string
			EnhanceAddOns []string
		}
	}](t, apitest.Request(t, f, "GET", at, "", nil, 200)).Conversation
	if got.Enhance != "improve:creative" || !slices.Equal(got.EnhanceAddOns, []string{"negative"}) {
		t.Errorf("the chat has %+v", got)
	}
}

// A batch of one person is rewritten together too, and still follows its first picture.
func TestAnEnhancedBatchOfOnePersonFollowsTheFirstPicture(t *testing.T) {
	t.Parallel()
	s := &script{reply: func(round int, _ []said, st *stream) {
		if round > 0 {
			st.text("Queued.")
			return
		}
		st.call("one", generateArgs(map[string]any{"prompts": pictures[:3], "same_person": true, "enhance": "improve:tidy"}))
		st.end()
	}, enhance: func(_ string, prompts []string) []map[string]string {
		var out []map[string]string
		for _, p := range prompts {
			out = append(out, map[string]string{"text": "Better: " + p})
		}
		return out
	}}
	f := guidedStudio(t, s)
	settled(t, f, ask(t, f))
	made := finished(t, f)
	if len(made) != 3 || len(made[0].ResultIDs) != 1 {
		t.Fatalf("made %+v", made)
	}
	for i, job := range made {
		references := apitest.ReferencesOf(t, f, job.ID)
		if follows := len(references) == 1 && references[0].ID == made[0].ResultIDs[0]; follows != (i > 0) ||
			!strings.HasPrefix(job.Prompt, "Better: "+pictures[i]) || strings.Contains(job.Prompt, "reference image") != follows {
			t.Errorf("picture %d ran %q from %+v", i+1, job.Prompt, references)
		}
	}
}
