package chat

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"go.mongodb.org/mongo-driver/v2/bson"
)

type libreChatFixture []libreChatConversation

func (f libreChatFixture) conversations(_ context.Context, subjects []string, since time.Time) ([]libreChatConversation, error) {
	var out []libreChatConversation
	for _, c := range f {
		if slices.Contains(subjects, c.Subject) && !c.UpdatedAt.Before(since) {
			out = append(out, c)
		}
	}
	return out, nil
}

func toolPart(name, args, output string) libreChatPart {
	p := libreChatPart{Type: "tool_call"}
	p.ToolCall.Name, p.ToolCall.Args, p.ToolCall.Output = name, args, output
	return p
}

func textPart(value string) libreChatPart { return libreChatPart{Type: "text", Text: value} }

func TestImportLibreChat(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	migrations, _ := fs.Sub(embedded, "migrations")
	if err := db.MigratePlugin(ctx, "chat", migrations); err != nil {
		t.Fatal(err)
	}
	var owner, member int64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('https://id.example owner','Owner','administrator') RETURNING id").Scan(&owner); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('https://id.example member','Member','user') RETURNING id").Scan(&member)
	})
	if err != nil {
		t.Fatal(err)
	}
	start := time.UnixMilli(1_700_000_000_000)
	studio := libreChatConversation{ID: "fox", Subject: "owner", Title: "Fox Pictures", Model: "claude", UpdatedAt: start, Messages: []libreChatMessage{
		{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Make a fox"},
		{ID: "a1", Parent: "u1", Content: []libreChatPart{textPart("On it."), toolPart("generate_mcp_studio", `{"prompt":"a fox"}`, `{"jobs":[{"id":7}]}`),
			toolPart("search_mcp_other", `{}`, "ignored"), textPart("Queued.")}},
	}}
	fixture := libreChatFixture{studio,
		{ID: "plain", Subject: "owner", Title: "Just Talk", UpdatedAt: start, Messages: []libreChatMessage{
			{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Hello"}, {ID: "a1", Parent: "u1", Text: "Hi"}}},
		{ID: "theirs", Subject: "someone", Title: "Their Fox", UpdatedAt: start, Messages: studio.Messages},
		{ID: "members", Subject: "member", Title: "Member's Fox", UpdatedAt: start, Messages: studio.Messages},
	}
	s := &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}, libreChat: fixture}
	since, err := s.importLibreChat(ctx, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	conversations := func() []Conversation {
		list, err := s.list(ctx, owner, "", 0, "", 10)
		if err != nil {
			t.Fatal(err)
		}
		return list
	}
	if got := conversations(); len(got) != 1 || got[0].ID != "fox" || got[0].Title != "Fox Pictures" || got[0].UpdatedAt != start.UnixMilli() {
		t.Fatalf("conversations = %+v", got)
	}
	// Every account's conversations are its own, whatever its role.
	if got, err := s.list(ctx, member, "", 0, "", 10); err != nil || len(got) != 1 || got[0].ID != "members" {
		t.Fatalf("member's conversations = %+v, %v", got, err)
	}
	messages, err := s.records(ctx, owner, "fox", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 4 || messages[1].Content != "On it." || len(messages[1].Calls) != 1 || messages[1].Calls[0].Function.Name != "generate" ||
		messages[2].Role != "tool" || messages[2].ToolCallID != messages[1].Calls[0].ID || messages[2].Content != `{"jobs":[{"id":7}]}` ||
		messages[3].Content != "Queued." || messages[3].Turn != "00000000-0000-0000-0000-000000000000" {
		t.Fatalf("messages = %+v", messages)
	}

	// The next turn's results are Studio's MCP run mcp:fox:a1, as LibreChat sent its user message's parent.
	studio.UpdatedAt = start.Add(time.Minute)
	studio.Messages = append(slices.Clone(studio.Messages), libreChatMessage{ID: "u2", Parent: "a1", Mine: true, Text: "Now edit it"},
		libreChatMessage{ID: "a2", Parent: "u2", Content: []libreChatPart{toolPart("studio-Edit_image_mcp_studio", `{"id":"legacy-1"}`, `{"jobs":[{"id":3}]}`)}})
	fixture[0] = studio
	if _, err := s.importLibreChat(ctx, since); err != nil {
		t.Fatal(err)
	}
	if got := conversations(); len(got) != 1 || got[0].Turn != "a1" {
		t.Fatalf("conversations = %+v", got)
	}
	messages, err = s.records(ctx, owner, "fox", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 7 || messages[5].Turn != "a1" || messages[5].Calls[0].Function.Name != "edit_image" || messages[6].Content != earlierResult {
		t.Fatalf("messages = %+v", messages)
	}
}

func TestStudioToolNamesAsLibreChatRecordsThem(t *testing.T) {
	for _, c := range []struct {
		name, server, tool string
		earlier, studio    bool
	}{
		{"studio-generate_mcp_studio", "studio", "generate", true, true},
		{"studio-Generate_mcp_studio", "", "generate", true, true},
		{"studio-Models", "", "models", true, true},
		{"generate_mcp_studio", "studio", "generate", false, true},
		{"review_mcp_studio-next", "", "", false, false},
		{"executeToolCode_mcp_kubernetes", "kubernetes", "", false, false},
		{"web_search", "", "", false, false},
	} {
		tool, earlier, studio := studioTool(c.name, c.server)
		if tool != c.tool || earlier != c.earlier || studio != c.studio {
			t.Errorf("%s (%s): %q %v %v", c.name, c.server, tool, earlier, studio)
		}
	}
}

// TestLibreChatMessagesDecodeAsStored decodes messages shaped as LibreChat's agents store them.
func TestLibreChatMessagesDecodeAsStored(t *testing.T) {
	var messages []libreChatMessage
	for _, doc := range []bson.M{
		{"messageId": "m1", "conversationId": "c1", "parentMessageId": "00000000-0000-0000-0000-000000000000", "user": "6ad335",
			"sender": "User", "text": "Make a fox", "isCreatedByUser": true, "createdAt": time.UnixMilli(1_700_000_000_000)},
		{"messageId": "m2", "conversationId": "c1", "parentMessageId": "m1", "user": "6ad335", "sender": "Agent", "text": "",
			"isCreatedByUser": false, "endpoint": "agents", "unfinished": false, "error": false, "content": bson.A{
				bson.M{"type": "think", "think": "Planning."},
				bson.M{"type": "tool_call", "tool_call": bson.M{"id": "call_1", "name": "studio-Generate_mcp_studio", "args": `{"prompt":"a fox"}`,
					"type": "tool_call", "progress": 1, "output": `{"jobs":[{"id":7}]}`, "stepId": "step_1", "toolPreparationDurationMs": int32(3),
					"toolExecutionDurationMs": int32(40), "runStepStatus": "completed", "runStepClosedAt": 1.7e12, "runStepDurationMs": int32(50),
					"mcpServerName": "studio"}},
				bson.M{"type": "text", "text": "Queued.", "tool_call_ids": bson.A{"call_1"}},
			}},
	} {
		data, err := bson.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		var m libreChatMessage
		if err := bson.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		messages = append(messages, m)
	}
	out, ok := libreChatThread(libreChatConversation{ID: "c1", Messages: messages})
	if !ok || messages[1].Conversation != "c1" || len(out) != 4 || out[1].Calls[0].Function.Name != "generate" || out[2].Content != earlierResult ||
		out[3].Content != "Queued." {
		t.Fatalf("thread %v: %+v", ok, out)
	}
}

// LibreChat can save a user message again after its reply, so the newest message is not always the latest branch's end.
func TestLibreChatThreadEndsAtTheNewestLeaf(t *testing.T) {
	out, ok := libreChatThread(libreChatConversation{ID: "c1", Messages: []libreChatMessage{
		{ID: "a1", Parent: "u1", Content: []libreChatPart{toolPart("studio-generate_mcp_studio", `{"prompt":"a fox"}`, `{}`)}},
		{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Make a fox"},
	}})
	if !ok || len(out) != 3 || out[0].Content != "Make a fox" || out[1].Calls[0].Function.Name != "generate" {
		t.Fatalf("thread %v: %+v", ok, out)
	}
}

// A newer branch without Studio calls leaves the newest branch that has them.
func TestLibreChatThreadKeepsTheNewestBranchWithStudioCalls(t *testing.T) {
	root := "00000000-0000-0000-0000-000000000000"
	out, ok := libreChatThread(libreChatConversation{ID: "c1", Messages: []libreChatMessage{
		{ID: "u1", Parent: root, Mine: true, Text: "Make a fox"},
		{ID: "a1", Parent: "u1", Content: []libreChatPart{toolPart("generate_mcp_studio", `{"prompt":"a fox"}`, `{}`)}},
		{ID: "u2", Parent: root, Mine: true, Text: "Just talk"},
		{ID: "a2", Parent: "u2", Text: "Sure."},
	}})
	if !ok || len(out) != 3 || out[0].Content != "Make a fox" || out[1].Calls[0].Function.Name != "generate" {
		t.Fatalf("thread %v: %+v", ok, out)
	}
}
