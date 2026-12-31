package chat_test

import (
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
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
		"never chosen":               {follows: true, enhance: "guides"},
		"account off":                {account: off, addOns: `["guide-negative"]`},
		"chat off":                   {chat: off, addOns: `["guide-negative"]`},
		"chat on, account off":       {account: off, chat: on, follows: true, enhance: "guides"},
		"chat off, asked for":        {chat: off, call: map[string]any{"enhance": "guides"}, enhance: "guides"},
		"chat off, add-on asked for": {chat: off, call: map[string]any{"enhance_add_ons": []string{"guides"}}, enhance: "guides", addOns: `["guides"]`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var system string
			s := &script{reply: func(round int, sent []said, st *stream) {
				if round > 0 {
					st.text("Queued.")
					return
				}
				system = sent[0].Content
				call := map[string]any{"prompt": pictures[0], "models": []string{radiancefake.InpaintModel, radiancefake.ImageModel}}
				for k, v := range test.call {
					call[k] = v
				}
				st.call("one", generateArgs(call))
				st.end()
			}}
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

// Chat turns Follow Guides off when asked, and the rest of the same reply is written without them.
func TestChatChangesItsOwnEnhance(t *testing.T) {
	t.Parallel()
	var systems, heard []string
	s := &script{reply: func(round int, sent []said, st *stream) {
		systems, heard = append(systems, sent[0].Content), append(heard, lastResult(sent))
		if round == 2 {
			st.text("Off now.")
			return
		}
		st.chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprint(round), "type": "function",
			"function": map[string]string{"name": "chat_enhance", "arguments": []string{`{}`, `{"add_ons":[]}`}[round]}}}}, "")
		st.end()
	}}
	f := guidedStudio(t, s)
	path := ask(t, f)
	settled(t, f, path)
	if want := []string{"", `{"account_default":true,"add_ons":["guides"]}`, `{"account_default":false,"add_ons":[]}`}; !slices.Equal(heard, want) {
		t.Errorf("heard %q, want %q", heard, want)
	}
	if len(systems) != 3 || !strings.Contains(systems[1], "Guide for sdxl") || strings.Contains(systems[2], "Guide for") {
		t.Errorf("briefed %q", systems)
	}
	if own := addOnsOf(t, f, "GET", path, "", 200); own == nil || len(*own) != 0 {
		t.Errorf("the chat has %v", own)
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
	apitest.Request(t, f, "PUT", path, `{"enhanceAddOns":["improve:fix"]}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", "/api/preferences", `{"chatPresets":[{"name":"Free","model":"fixture-chat","enhanceAddOns":[]},{"name":"Plain","model":"fixture-chat"}]}`, nil, 200).Body.Close()
	want("POST", base, `{"model":"preset:own:Free"}`, 201, none...)
	want("PUT", path, `{"model":"preset:own:Free"}`, 200, none...)
	want("PUT", path, `{"model":"preset:own:Plain"}`, 200)
	want("POST", base, `{"model":"fixture-chat","enhanceAddOns":["guides"]}`, 201, "guides")
}
