package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// testChat is a Chat service with one conversation, "c", on the cloud model "cloud/talker", which
// converse answers. publish hears every event Chat sends.
func testChat(t *testing.T, converse func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error),
	publish func(kind string, value any)) (*service, store.Account) {
	t.Helper()
	ctx := t.Context()
	db := chattest.NewStore(t)
	a := store.Account{Access: store.Access{Features: map[string]bool{"cloudModels": true}}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
			VALUES ('c',?,'Talk','cloud/talker','idle','','t',0)`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/talker"}}
	listed[0].Capabilities.Chat, listed[0].Capabilities.Tools = true, true
	s := newService(assistant.New(plugin.Services{Store: db, Context: ctx, Enabled: func(string) bool { return false }, Assistant: testAssistant(),
		Publish: func(_ int64, kind string, value any) error { publish(kind, value); return nil },
		Cloud: &plugin.Cloud{
			Models:   func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: converse}}))
	t.Cleanup(s.wg.Wait)
	return s, a
}

// say starts a turn on "c" with the person's words and waits for it to end, returning its last event.
func say(t *testing.T, s *service, a store.Account, turns <-chan plugin.ChatTurn, words string) plugin.ChatTurn {
	t.Helper()
	ask := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: words}}}, nil
	}
	if _, err := s.begin(t.Context(), a, "c", "", nil, ask); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case turn := <-turns:
			if turn.Status != "running" {
				return turn
			}
		case <-time.After(20 * time.Second):
			t.Fatal("the turn did not finish")
		}
	}
}

// Taste is for what the person wants generated: Chat is told other facts stay in the
// conversation.
func TestChatKeepsOtherFactsOutOfTaste(t *testing.T) {
	t.Parallel()
	type asked struct {
		system string
		tools  []string
	}
	requests := make(chan asked, 4)
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		r := asked{system: messages[0].Content}
		for _, tool := range tools {
			r.tools = append(r.tools, tool.Function.Name)
		}
		requests <- r
		return radiance.ChatMessage{Role: "assistant", Content: "Noted."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Tools = map[string]plugin.Tool{"edit_taste": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`)}}

	const words = "Remember this for later: my favourite colour is teal"
	say(t, s, a, turns, words)
	r := <-requests
	if !strings.Contains(r.system, "Anything else they ask you to remember for later chats, save with memory") || !slices.Contains(r.tools, "edit_taste") {
		t.Fatalf("a generating chat was not told taste is only for generation: %+v", r)
	}
}

// After a generation tool queues work, the assistant is told it is queued, not made, and that the
// conversation's cards show it, so its reply says what is true.
func TestChatSaysGenerationIsQueued(t *testing.T) {
	t.Parallel()
	type asked struct {
		system string
		last   radiance.ChatMessage
	}
	requests := make(chan asked, 4)
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		requests <- asked{system: messages[0].Content, last: messages[len(messages)-1]}
		if len(requests) == 1 {
			call := radiance.ChatCall{ID: "call", Type: "function"}
			call.Function.Name, call.Function.Arguments = "generate", `{"prompts":["A heron at dawn"],"title":"Heron at Dawn","notes":"A heron, as asked."}`
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "I queued one picture of a heron."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Tools = map[string]plugin.Tool{"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`),
		Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
			return map[string]any{"jobs": []map[string]any{{"id": 1, "status": "queued"}}, "note": "Queued, not made yet"}, nil
		}}}

	say(t, s, a, turns, "Make a picture of a heron")
	<-requests
	r := <-requests
	if !strings.Contains(r.system, "A generation tool only queues the work") || r.last.Role != "tool" || !strings.Contains(r.last.Content, "Queued, not made yet") {
		t.Fatalf("the assistant was not told its pictures are queued: %+v", r)
	}
	if !strings.Contains(r.system, "loras or suggest_loras") ||
		!strings.Contains(r.system, "then total, then prompts") {
		t.Fatalf("the assistant was not told to batch generate calls and call LoRA tools only before generate: %q", r.system)
	}
}

// A chat whose saved model is no longer offered asks for another, and moves to the one the next
// message names.
func TestChatLeavesAModelNoLongerOffered(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{Role: "assistant", Content: "Hello."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE chat_conversations SET model='cloud/gone/talker'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ask := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Hi"}}}, nil
	}
	if _, err := s.begin(t.Context(), a, "c", "", nil, ask); !errors.Is(err, assistant.ErrModel) {
		t.Fatalf("a model no longer offered: %v", err)
	}
	c, err := s.begin(t.Context(), a, "c", "cloud/talker", nil, ask)
	if err != nil || c.Model != "cloud/talker" {
		t.Fatalf("the chat did not move to the named model: %+v %v", c, err)
	}
	for turn := range turns {
		if turn.Status != "running" {
			if turn.Status != "idle" {
				t.Fatalf("the reply failed: %v", turn)
			}
			break
		}
	}
}

// Only a reply claiming media no tool made goes back to make it; a plain answer opening "Here are" stands.
func TestClaimsResultsOnlyForMedia(t *testing.T) {
	t.Parallel()
	for reply, claims := range map[string]bool{
		"Here are 20 all-new ones.":                                     true,
		"Here’s your image of the harbour.":                             true,
		"I've queued four more.":                                        true,
		"Here's a breakdown of the differences between the two styles.": false,
		"Here are a few ideas for your next prompt:":                    false,
		"Here are 3 tips for sharper hands.":                            false,
	} {
		if claimsResults(reply) != claims {
			t.Errorf("%q claims results: want %v", reply, claims)
		}
	}
}

// A model without tool calls is told it can't generate, so it says so rather than that no tool is offered.
func TestChatWithoutToolsSaysItCantGenerate(t *testing.T) {
	t.Parallel()
	systems := make(chan string, 2)
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if len(tools) > 0 {
			t.Error("a model without tool calls was offered tools")
		}
		systems <- messages[0].Content
		return radiance.ChatMessage{Role: "assistant", Content: "This model can't make pictures."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		m := radiance.Model{ID: "cloud/talker"}
		m.Capabilities.Chat = true
		return []radiance.Model{m}, nil
	}
	s.Tools = map[string]plugin.Tool{"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`)}}

	say(t, s, a, turns, "Make me a picture of a lighthouse")
	if system := <-systems; !strings.Contains(system, "can't use Studio's tools") {
		t.Fatalf("the model was not told it can't generate: %q", system)
	}
}

// The assistant saves what the person sets for the whole chat, which later turns hear first.
func TestChatKeepsStandingInstructions(t *testing.T) {
	t.Parallel()
	systems := make(chan string, 4)
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if strings.HasPrefix(messages[0].Content, titleInstruction) {
			return radiance.ChatMessage{Role: "assistant", Content: "Portraits"}, nil
		}
		systems <- messages[0].Content
		if last := messages[len(messages)-1]; last.Role == "user" && strings.Contains(last.Content, "from now on") {
			call := radiance.ChatCall{ID: "call", Type: "function"}
			call.Function.Name, call.Function.Arguments = standingTool, `{"instructions":"Portrait orientation"}`
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{call}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Noted."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	say(t, s, a, turns, "Portrait orientation from now on")
	say(t, s, a, turns, "A lighthouse")
	var last string
	for len(systems) > 0 {
		last = <-systems
	}
	if !strings.HasPrefix(last, "The person's standing instructions for this chat") || !strings.Contains(last, "Portrait orientation") {
		t.Fatalf("the next turn did not hear the standing instructions: %q", last)
	}
}

// A chat with an outside server on offers that server's tools beside Studio's and runs them.
func TestChatOffersOutsideServerTools(t *testing.T) {
	t.Parallel()
	offered := make(chan []string, 4)
	turns := make(chan plugin.ChatTurn, 8)
	calls := 0
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		var names []string
		for _, tool := range tools {
			names = append(names, tool.Function.Name)
		}
		offered <- names
		if messages[len(messages)-1].Role == "user" {
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: "1", Type: "function", Function: radiance.ChatFunction{Name: "home__lights", Arguments: "{}"}}}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Servers = &plugin.Servers{Tools: func(_ context.Context, _ store.Account, ids []string) (map[string]plugin.Tool, []string, error) {
		if !slices.Equal(ids, []string{"home"}) {
			t.Errorf("asked for servers %v", ids)
		}
		return map[string]plugin.Tool{"home__lights": {InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
			calls++
			return map[string]string{"result": "on"}, nil
		}}}, nil, nil
	}}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `UPDATE chat_conversations SET servers='["home"]' WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	say(t, s, a, turns, "Turn the lights on")
	if names := <-offered; !slices.Contains(names, "home__lights") || calls != 1 {
		t.Fatalf("offered %v, called %d times", names, calls)
	}
}

// testAssistant writes Studio's after-turn text with a cloud model that offers two next messages.
func testAssistant() *radiance.Assistant {
	return &radiance.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
		return `{"next":["Make it night","Animate it"]}`, nil
	}}
}

// A finished reply offers next messages, and the next turn clears them.
func TestChatOffersNextMessages(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	changed := make(chan wire.Conversation, 8)
	s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{Role: "assistant", Content: "Here you go."}, nil
	}, func(kind string, value any) {
		switch kind {
		case "chat.turn":
			turns <- value.(plugin.ChatTurn)
		case "chat.conversation.changed":
			changed <- value.(wire.Conversation)
		}
	})
	say(t, s, a, turns, "A lighthouse")
	s.wg.Wait()
	var last wire.Conversation
	for len(changed) > 0 {
		last = <-changed
	}
	if !slices.Equal(last.Next, []string{"Make it night", "Animate it"}) {
		t.Fatalf("offered %v", last.Next)
	}
	c, err := s.conversations.Lookup(t.Context(), a.ID, "c")
	if err != nil || len(c.Next) != 2 {
		t.Fatal(c.Next, err)
	}
	ask := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "More"}}}, nil
	}
	if c, err = s.begin(t.Context(), a, "c", "", nil, ask); err != nil || len(c.Next) != 0 {
		t.Fatalf("a new turn kept %v, %v", c.Next, err)
	}
	s.wg.Wait()
}

// What the person asks Chat to remember is saved to the account and read by every later chat.
func TestChatRemembersAcrossChats(t *testing.T) {
	t.Parallel()
	systems := make(chan string, 8)
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		systems <- messages[0].Content
		if last := messages[len(messages)-1]; last.Role == "user" && strings.Contains(last.Content, "Remember") {
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: "1", Type: "function", Function: radiance.ChatFunction{Name: memoryTool, Arguments: `{"memory":"Lives in Sydney"}`}}}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Noted."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	say(t, s, a, turns, "Remember that I live in Sydney")
	s.wg.Wait()
	prefs, err := s.Store.Preferences(t.Context(), a.ID)
	if err != nil || prefs.ChatMemory == nil || *prefs.ChatMemory != "Lives in Sydney" {
		t.Fatalf("saved %v, %v", prefs.ChatMemory, err)
	}
	for len(systems) > 0 {
		<-systems
	}
	say(t, s, a, turns, "What's the weather like?")
	if system := <-systems; !strings.Contains(system, "Lives in Sydney") {
		t.Fatalf("the next turn was not told the memory: %s", system)
	}
	s.wg.Wait()
}

// An empty reply is asked for once more, and a second ends the turn with its reason rather than
// as a finished blank reply.
func TestChatEmptyReplyAsksOnceThenFails(t *testing.T) {
	t.Parallel()
	var asked []string
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		asked = append(asked, messages[len(messages)-1].Content)
		return radiance.ChatMessage{Role: "assistant", Content: " "}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	turn := say(t, s, a, turns, "Hi")
	if turn.Status != "failed" || turn.Error != errBlank.Error() || len(asked) != 2 || asked[1] != blankNudge {
		t.Fatalf("an empty reply should be asked for once, then fail: %v %q", turn, asked)
	}
}

// A question with choices ends the reply until the person answers, and a malformed one goes back
// to the model.
func TestChatAskEndsTheReply(t *testing.T) {
	t.Parallel()
	var rounds int
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if len(tools) == 0 {
			return radiance.ChatMessage{Role: "assistant", Content: `{"title":"Poster"}`}, nil
		}
		rounds++
		arguments := `{"question":"Which shape?","choices":["Square"]}`
		if rounds > 1 {
			arguments = `{"question":"Which shape?","choices":["Square","Portrait"]}`
		}
		return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: fmt.Sprint(rounds), Type: "function", Function: radiance.ChatFunction{Name: askTool, Arguments: arguments}}}}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	turn := say(t, s, a, turns, "Make a poster")
	s.wg.Wait()
	records, err := s.conversations.Records(t.Context(), a.ID, "c", 0, true)
	if err != nil || turn.Status != "idle" || rounds != 2 {
		t.Fatalf("turn %v after %d rounds, %v", turn, rounds, err)
	}
	if last := records[len(records)-1]; last.Role != "tool" || !strings.Contains(last.Content, "asked") {
		t.Fatalf("the reply should end on the question: %+v", last)
	}
}

// A plan needs two to twelve short steps.
func TestChatPlanSteps(t *testing.T) {
	t.Parallel()
	if got := planned(`{"steps":[{"step":"Write","done":true},{"step":"Queue","done":false}]}`); got["error"] != "" {
		t.Fatal(got)
	}
	if got := planned(`{"steps":[{"step":"Write","done":true}]}`); got["error"] == "" {
		t.Fatal("one step should go back to the model")
	}
}

// An outside tool that changes things waits for the person, and runs once they allow it.
func TestChatHoldsAnOutsideChange(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if last := messages[len(messages)-1]; len(tools) > 0 && last.Role == "user" {
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: last.Content, Type: "function", Function: radiance.ChatFunction{Name: "home__on", Arguments: `{}`}}}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	ran := 0
	s.Servers = &plugin.Servers{Tools: func(context.Context, store.Account, []string) (map[string]plugin.Tool, []string, error) {
		return map[string]plugin.Tool{"home__on": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`),
			Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
				ran++
				return map[string]string{"result": "On"}, nil
			}}}, nil, nil
	}}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE chat_conversations SET servers='["home"]' WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	say(t, s, a, turns, "Turn on")
	s.wg.Wait()
	records, err := s.conversations.Records(t.Context(), a.ID, "c", 0, true)
	if err != nil || ran != 0 || records[len(records)-1].Content != `{"held":"`+held+`"}` {
		t.Fatalf("ran %d times, ending %+v, %v", ran, records[len(records)-1], err)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE chat_conversations SET allowed='home__on' WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	say(t, s, a, turns, "Allow")
	s.wg.Wait()
	if ran != 1 || s.conversations.UseAllowance(t.Context(), a.ID, "c", allowance("home__on", "{}")) {
		t.Fatalf("an allowed call ran %d times, or stayed allowed", ran)
	}
}

// A risky change of Studio's own waits too, and allowing it allows only what the person saw.
func TestChatHoldsARiskyChange(t *testing.T) {
	t.Parallel()
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if last := messages[len(messages)-1]; len(tools) > 0 && last.Role == "user" {
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: last.Content, Type: "function", Function: radiance.ChatFunction{Name: "maintenance", Arguments: `{ "action":"restart" }`}}}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	ran := 0
	s.Tools = map[string]plugin.Tool{"maintenance": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`),
		Asks: func(raw json.RawMessage) bool { return strings.Contains(string(raw), "restart") },
		Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
			ran++
			return map[string]bool{"restarting": true}, nil
		}}}
	say(t, s, a, turns, "Restart")
	s.wg.Wait()
	records, err := s.conversations.Records(t.Context(), a.ID, "c", 0, true)
	if err != nil || ran != 0 || records[len(records)-1].Content != `{"held":"`+held+`"}` {
		t.Fatalf("ran %d times, ending %+v, %v", ran, records[len(records)-1], err)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE chat_conversations SET allowed=? WHERE id='c'`, allowance("maintenance", `{"action":"restart"}`))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if s.conversations.UseAllowance(t.Context(), a.ID, "c", allowance("maintenance", `{"action":"restart","service":"image"}`)) {
		t.Fatal("an allowed call let another run")
	}
	say(t, s, a, turns, "Allow")
	s.wg.Wait()
	if ran != 1 {
		t.Fatalf("an allowed call ran %d times", ran)
	}
}

// Past a handful of connected tools, a search offers the ones that match.
func TestChatFindsConnectedTools(t *testing.T) {
	t.Parallel()
	tools := map[string]plugin.Tool{"home__light_on": {Description: "Turn a light on."}}
	for i := range fewTools {
		tools[fmt.Sprintf("home__sensor_%d", i)] = plugin.Tool{Description: "Read a sensor."}
	}
	var found []string
	got, _ := json.Marshal(findTools(tools, `{"query":"turn on the light"}`, &found))
	if !slices.Equal(found, []string{"home__light_on"}) || !strings.Contains(string(got), "home__light_on") {
		t.Fatalf("found %v from %s", found, got)
	}
}

// A query's words match a tool's whole words or their starts, never the middle of one.
func TestFindToolsMatchesWordsAndTheirStarts(t *testing.T) {
	t.Parallel()
	tools := map[string]plugin.Tool{
		"civitai_save":     {Description: "Import a LoRA or picture from Civitai."},
		"collections":      {Description: "List and arrange collections."},
		"home__light_on":   {Description: "Turn a light on."},
		"home__thermostat": {Description: "Heat the station."},
	}
	for query, want := range map[string][]string{
		"turn on a light": {"home__light_on"},
		"collect":         {"collections"},
		"LoRA, please":    {"civitai_save"},
		"stat":            {"home__thermostat"},
		"ion":             nil,
		"on a":            nil,
		"heat and light":  {"home__light_on", "home__thermostat"},
	} {
		var found []string
		args, _ := json.Marshal(map[string]string{"query": query})
		findTools(tools, string(args), &found)
		if slices.Sort(found); !slices.Equal(found, want) {
			t.Errorf("%q found %v, want %v", query, found, want)
		}
	}
}

// A resumed turn remembers tool calls already saved after the last user message (so it won't nudge
// to generate again), and nudges the model to continue after a cut-off assistant text reply.
func TestResumedTurnRemembersCallsAndNudgesCutoff(t *testing.T) {
	t.Parallel()
	var seen [][]radiance.ChatMessage
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if len(tools) == 0 {
			return radiance.ChatMessage{Role: "assistant", Content: `{"title":"Resumed"}`}, nil
		}
		seen = append(seen, slices.Clone(messages))
		return radiance.ChatMessage{Role: "assistant", Content: "I queued 2 images for you."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Tools = map[string]plugin.Tool{"generate": {Mutates: true, InputSchema: json.RawMessage(`{"type":"object"}`), Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
		return map[string]any{"queued": 1}, nil
	}}}
	// Seed a failed turn that already called generate and then got cut off mid-reply.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		c := wire.Conversation{ID: "c"}
		if _, err := conversations.AppendMessages(t.Context(), tx, c,
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Make two foxes"}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: "call-1", Type: "function", Function: radiance.ChatFunction{Name: "generate", Arguments: `{}`}}}}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: "call-1", Content: `{"queued":1}`}},
			wire.Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Content: "I started"}},
		); err != nil {
			return err
		}
		_, err := tx.Exec(`UPDATE chat_conversations SET status='failed',error='cut off' WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.begin(t.Context(), a, "c", "", nil, func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	var last plugin.ChatTurn
	for last.Status != "idle" && last.Status != "failed" {
		last = <-turns
	}
	s.wg.Wait()
	if last.Status != "idle" || len(seen) != 1 {
		t.Fatalf("resumed turn should finish in one round without unmadeNudge: status=%v rounds=%d", last, len(seen))
	}
	if end := seen[0][len(seen[0])-1]; end.Role != "user" || end.Content != continueNudge {
		t.Fatalf("resumed cut-off reply should end with continueNudge, got %+v", end)
	}
}

// Chat mentions a plugin's tools in its system instruction only while that plugin is on.
func TestChatInstructionMentionsPluginsOnlyWhenEnabled(t *testing.T) {
	t.Parallel()
	check := func(enabled ...string) string {
		s := newService(assistant.New(plugin.Services{Enabled: func(id string) bool { return slices.Contains(enabled, id) }}))
		return s.instruction()
	}
	none := strings.ToLower(check())
	// Taste's tool isn't offered while Taste is off.
	if strings.Contains(none, "call taste") || !strings.Contains(check("taste"), "call taste") {
		t.Fatalf("the instruction should send Chat to Taste only while it is on: %q", none)
	}
}

// civitai_install is offered in Chat to administrators only; check_updates runs immediately while
// install waits for confirmation, and vision look tools are offered only to vision models.
func TestChatCivitaiInstallAndVisionLookTools(t *testing.T) {
	t.Parallel()
	installTool := plugin.Tool{
		Title: "Install from Civitai", Admin: true, Mutates: true,
		InputSchema: json.RawMessage(`{"type":"object"}`),
		Asks: func(raw json.RawMessage) bool {
			var args struct{ Action string }
			return json.Unmarshal(raw, &args) == nil && args.Action == "install"
		},
	}
	if !allowedTool("civitai_install", installTool, store.Account{Role: store.Administrator}) {
		t.Fatal("civitai_install should be allowed in Chat for administrators")
	}
	if allowedTool("civitai_install", installTool, store.Account{Role: store.User}) {
		t.Fatal("civitai_install should not be allowed in Chat for ordinary members")
	}

	var offeredBlind, offeredVision []string
	var sawImage bool
	turns := make(chan plugin.ChatTurn, 8)
	round := 0
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		round++
		names := make([]string, 0, len(tools))
		for _, tool := range tools {
			names = append(names, tool.Function.Name)
		}
		if round == 1 {
			offeredBlind = names
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{
				ID: "chk", Type: "function", Function: radiance.ChatFunction{Name: "civitai_install", Arguments: `{"action":"check_updates"}`},
			}}}, nil
		}
		if round == 2 {
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{
				ID: "inst", Type: "function", Function: radiance.ChatFunction{Name: "civitai_install", Arguments: `{"action":"install","version":42}`},
			}}}, nil
		}
		if round == 3 {
			offeredVision = names
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{
				ID: "look", Type: "function", Function: radiance.ChatFunction{Name: "civitai_look", Arguments: `{"ids":[10]}`},
			}}}, nil
		}
		for _, m := range messages {
			if len(m.Images) > 0 && strings.HasPrefix(m.Images[0], "data:image/webp;base64,") {
				sawImage = true
			}
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Looks great."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	a.Role = store.Administrator
	checked, installed := 0, 0
	installTool.Call = func(_ context.Context, _ store.Account, raw json.RawMessage) (any, error) {
		var args struct{ Action string }
		_ = json.Unmarshal(raw, &args)
		if args.Action == "check_updates" {
			checked++
			return map[string]int{"updates": 1}, nil
		}
		installed++
		return map[string]bool{"started": true}, nil
	}
	s.Tools = map[string]plugin.Tool{
		"civitai_install": installTool,
		"civitai_look": {
			Title: "Look at Civitai Media", ReturnsImages: true, InputSchema: json.RawMessage(`{"type":"object"}`),
			Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
				return plugin.Images{
					Value:  map[string]any{"items": []map[string]any{{"id": 10}}},
					Images: []plugin.Image{{MIME: "image/webp", Data: []byte("webp-bytes")}},
				}, nil
			},
		},
	}

	// Non-vision model: civitai_look is withheld, check_updates runs immediately, install is held.
	say(t, s, a, turns, "Check updates and install version 42")
	s.wg.Wait()
	if slices.Contains(offeredBlind, "civitai_look") || !slices.Contains(offeredBlind, "civitai_install") {
		t.Fatalf("blind model offered = %v", offeredBlind)
	}
	if checked != 1 || installed != 0 {
		t.Fatalf("expected check_updates=1 install=0 (held), got %d %d", checked, installed)
	}

	// Vision model: civitai_look is offered and its returned WebP image reaches the next round.
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		m := radiance.Model{ID: "cloud/talker"}
		m.Capabilities.Chat, m.Capabilities.Tools, m.Capabilities.ImageInput = true, true, true
		return []radiance.Model{m}, nil
	}
	say(t, s, a, turns, "Look at Civitai image 10")
	s.wg.Wait()
	if !slices.Contains(offeredVision, "civitai_look") || !sawImage {
		t.Fatalf("vision model offered=%v sawImage=%v", offeredVision, sawImage)
	}
}

// Transient cloud gateway errors retry with visible status before succeeding, non-retryable 400/401
// fail immediately, cancellation stops retry cleanly, and a mid-stream drop continues once.
func TestChatRetriesTransientFailures(t *testing.T) {
	savedDelays := RetryDelays
	RetryDelays = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { RetryDelays = savedDelays })

	t.Run("transient_then_succeeds", func(t *testing.T) {
		var mu sync.Mutex
		var waited []string
		turns := make(chan plugin.ChatTurn, 8)
		calls := 0
		errs := []error{
			&radiance.HTTPError{Status: 502, Upstream: "Cloud gateway"},
			io.ErrUnexpectedEOF,
		}
		s, a := testChat(t, func(_ context.Context, _ string, _ []radiance.ChatMessage, _ []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
			calls++
			if calls <= len(errs) {
				return radiance.ChatMessage{}, errs[calls-1]
			}
			if delta != nil {
				delta("Recovered.")
			}
			return radiance.ChatMessage{Role: "assistant", Content: "Recovered."}, nil
		}, func(kind string, value any) {
			switch kind {
			case "chat.turn":
				turns <- value.(plugin.ChatTurn)
			case "chat.conversation.changed":
				if w := value.(wire.Conversation).Waiting; w != "" {
					mu.Lock()
					waited = append(waited, w)
					mu.Unlock()
				}
			}
		})
		end := say(t, s, a, turns, "Hello")
		s.wg.Wait()
		if end.Status != "idle" || calls != 3 {
			t.Fatalf("status=%v calls=%d, want idle after 3 calls", end, calls)
		}
		mu.Lock()
		gotWaited := slices.Clone(waited)
		mu.Unlock()
		if !slices.ContainsFunc(gotWaited, func(w string) bool { return strings.HasPrefix(w, "Retrying ") }) {
			t.Fatalf("expected Retrying status line, got %v", gotWaited)
		}
	})

	t.Run("non_retryable_fails_immediately", func(t *testing.T) {
		for _, status := range []int{400, 401} {
			calls := 0
			turns := make(chan plugin.ChatTurn, 8)
			s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
				calls++
				return radiance.ChatMessage{}, &radiance.HTTPError{Status: status, Upstream: "Cloud gateway", Message: "bad"}
			}, func(kind string, value any) {
				if kind == "chat.turn" {
					turns <- value.(plugin.ChatTurn)
				}
			})
			end := say(t, s, a, turns, "Hi")
			s.wg.Wait()
			if end.Status != "failed" || calls != 1 {
				t.Fatalf("HTTP %d: status=%v calls=%d, want failed after 1 call", status, end, calls)
			}
		}
	})

	t.Run("mid_stream_drop_continues_once", func(t *testing.T) {
		calls := 0
		var lastPrompts []string
		turns := make(chan plugin.ChatTurn, 8)
		s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
			calls++
			lastPrompts = append(lastPrompts, messages[len(messages)-1].Content)
			if calls == 1 {
				delta("First half")
				return radiance.ChatMessage{}, radiance.ErrEnded
			}
			delta(" second half.")
			return radiance.ChatMessage{Role: "assistant", Content: " second half."}, nil
		}, func(kind string, value any) {
			if kind == "chat.turn" {
				turns <- value.(plugin.ChatTurn)
			}
		})
		end := say(t, s, a, turns, "Write a sentence")
		s.wg.Wait()
		if end.Status != "idle" || calls != 2 || lastPrompts[1] != continueNudge {
			t.Fatalf("status=%v calls=%d prompts=%q", end, calls, lastPrompts)
		}
	})

	t.Run("stop_cancels_retry_sleep", func(t *testing.T) {
		RetryDelays = []time.Duration{5 * time.Second}
		defer func() { RetryDelays = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond} }()
		retrying := make(chan struct{}, 1)
		turns := make(chan plugin.ChatTurn, 8)
		calls := 0
		s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			calls++
			return radiance.ChatMessage{}, &radiance.HTTPError{Status: 503, Upstream: "Cloud gateway"}
		}, func(kind string, value any) {
			switch kind {
			case "chat.turn":
				turns <- value.(plugin.ChatTurn)
			case "chat.conversation.changed":
				if strings.HasPrefix(value.(wire.Conversation).Waiting, "Retrying ") {
					select {
					case retrying <- struct{}{}:
					default:
					}
				}
			}
		})
		ask := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
			return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Hello"}}}, nil
		}
		if _, err := s.begin(t.Context(), a, "c", "", nil, ask); err != nil {
			t.Fatal(err)
		}
		<-retrying
		s.mu.Lock()
		cancel := s.running["c"]
		s.mu.Unlock()
		cancel(errStopped)
		var end plugin.ChatTurn
		for end.Status != "stopped" && end.Status != "failed" && end.Status != "idle" {
			end = <-turns
		}
		s.wg.Wait()
		if end.Status != "stopped" || calls != 1 {
			t.Fatalf("stopped during retry: status=%v calls=%d", end, calls)
		}
	})
}

// When Studio has more than fewTools built-ins, infrequent ones stay out of initial tool schemas
// until found via find_tools, while remaining listed by name and directly callable.
func TestChatDefersInfrequentBuiltinTools(t *testing.T) {
	t.Parallel()
	var round int
	var offered [][]string
	var systems []string
	var directCalled, foundCalled bool
	turns := make(chan plugin.ChatTurn, 8)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, tools []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		round++
		var names []string
		for _, tool := range tools {
			names = append(names, tool.Function.Name)
		}
		offered = append(offered, names)
		systems = append(systems, messages[0].Content)
		switch round {
		case 1:
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{
				{ID: "1", Type: "function", Function: radiance.ChatFunction{Name: findTool, Arguments: `{"query":"civitai search"}`}},
				{ID: "2", Type: "function", Function: radiance.ChatFunction{Name: "dream_settings", Arguments: `{}`}},
			}}, nil
		case 2:
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{
				{ID: "3", Type: "function", Function: radiance.ChatFunction{Name: "civitai", Arguments: `{}`}},
			}}, nil
		default:
			return radiance.ChatMessage{Role: "assistant", Content: "Done."}, nil
		}
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	s.Tools = map[string]plugin.Tool{
		"generate": {Description: "Queue generation", InputSchema: json.RawMessage(`{"type":"object"}`)},
		"civitai": {Description: "Search Civitai models and examples", InputSchema: json.RawMessage(`{"type":"object"}`),
			Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
				foundCalled = true
				return map[string]string{"ok": "yes"}, nil
			}},
		"dream_settings": {Description: "Read Dream settings", InputSchema: json.RawMessage(`{"type":"object"}`),
			Call: func(context.Context, store.Account, json.RawMessage) (any, error) {
				directCalled = true
				return map[string]string{"ok": "yes"}, nil
			}},
	}
	for i := range fewTools {
		name := fmt.Sprintf("extra_tool_%02d", i)
		s.Tools[name] = plugin.Tool{Description: "Extra tool", InputSchema: json.RawMessage(`{"type":"object"}`)}
	}
	say(t, s, a, turns, "Check Civitai")
	s.wg.Wait()
	if len(offered) < 2 {
		t.Fatalf("expected at least 2 rounds, got %d", len(offered))
	}
	if !slices.Contains(offered[0], "generate") || !slices.Contains(offered[0], findTool) {
		t.Fatalf("round 1 missing core/find tool: %v", offered[0])
	}
	if slices.Contains(offered[0], "civitai") || slices.Contains(offered[0], "dream_settings") {
		t.Fatalf("round 1 offered deferred built-in tools eagerly: %v", offered[0])
	}
	if !strings.Contains(systems[0], "Additional Studio tools available via find_tools:") || !strings.Contains(systems[0], "civitai") {
		t.Fatalf("round 1 system prompt missing deferred tool note: %q", systems[0])
	}
	if !slices.Contains(offered[1], "civitai") {
		t.Fatalf("round 2 did not offer found built-in tool: %v", offered[1])
	}
	if !directCalled || !foundCalled {
		t.Fatalf("directCalled=%v foundCalled=%v, want both true", directCalled, foundCalled)
	}
}

// choreModel routes mechanical chores off a cloud conversation model onto an idle resident local
// model when free, else the configured assistant model, while keeping a local conversation model.
func TestChoreModelRouting(t *testing.T) {
	t.Parallel()
	fleetBusy := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"qwen-local","capabilities":{"chat":true},"state":"resident"}]}`)
		case "/admin/fleet":
			if fleetBusy {
				fmt.Fprint(w, `{"models":[{"id":"flux","state":"resident","in_flight":1}]}`)
			} else {
				fmt.Fprint(w, `{"models":[{"id":"qwen-local","state":"resident","in_flight":0}]}`)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	s, a := testChat(t, nil, func(string, any) {})
	a.Access.AllModels = true
	s.Radiance = radiance.New(srv.URL, "")
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		talker := radiance.Model{ID: "cloud/talker"}
		talker.Capabilities.Chat, talker.Capabilities.Tools = true, true
		writer := radiance.Model{ID: "cloud/writer"}
		writer.Capabilities.Chat = true
		return []radiance.Model{talker, writer}, nil
	}

	if _, got := s.choreModel(t.Context(), a, "qwen-local"); got != "qwen-local" {
		t.Fatalf("local conversation model: got %q, want qwen-local", got)
	}
	if _, got := s.choreModel(t.Context(), a, "cloud/talker"); got != "qwen-local" {
		t.Fatalf("idle resident local model: got %q, want qwen-local", got)
	}
	fleetBusy = true
	s.Radiance = radiance.New(srv.URL, "")
	if _, got := s.choreModel(t.Context(), a, "cloud/talker"); got != "cloud/writer" {
		t.Fatalf("busy fleet fallback to assistant model: got %q, want cloud/writer", got)
	}
}

// Chat is told the day where the person is and runs its tools in that time zone, which the message
// carries, so a queued or resumed turn keeps it.
func TestChatKnowsThePersonsDay(t *testing.T) {
	t.Parallel()
	asked := make(chan string, 8)
	turns := make(chan plugin.ChatTurn, 16)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if messages[len(messages)-1].Role == "user" && strings.HasPrefix(messages[0].Content, "You are the Studio assistant.") {
			asked <- messages[len(messages)-1].Content
			return radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{{ID: "1", Type: "function", Function: radiance.ChatFunction{Name: "search", Arguments: "{}"}}}}, nil
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Two pictures."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	zones := make(chan string, 1)
	s.Tools = map[string]plugin.Tool{"search": {InputSchema: json.RawMessage(`{"type":"object"}`),
		Call: func(ctx context.Context, _ store.Account, _ json.RawMessage) (any, error) {
			zones <- s.Zone(ctx).String()
			return []string{}, nil
		}}}
	// 14 hours ahead of UTC, it is already tomorrow there for most of the day.
	const zone = "Pacific/Kiritimati"
	there, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	day := func() string { return time.Now().In(there).Format("Monday, 2 January 2006") }
	before := day()
	if _, err := s.begin(t.Context(), a, "c", "", nil, func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "What did I make today?"}, TimeZone: zone}}, nil
	}); err != nil {
		t.Fatal(err)
	}
	for turn := range turns {
		if turn.Status != "running" {
			break
		}
	}
	if said := <-asked; !strings.Contains(said, before) && !strings.Contains(said, day()) {
		t.Errorf("Chat was not told it is %s: %q", before, said)
	}
	if got := <-zones; got != zone {
		t.Errorf("the tool ran in %s", got)
	}
}
