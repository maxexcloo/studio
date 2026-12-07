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
	var owner int64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('https://id.example owner','Owner','administrator') RETURNING id").Scan(&owner)
	})
	if err != nil {
		t.Fatal(err)
	}
	start := time.UnixMilli(1_700_000_000_000)
	studio := libreChatConversation{ID: "fox", Subject: "owner", Title: "Fox Pictures", Model: "claude", UpdatedAt: start, Messages: []libreChatMessage{
		{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Make a fox"},
		{ID: "a1", Parent: "u1", Content: []libreChatPart{textPart("On it."), toolPart("generate_mcp_studio-next", `{"prompt":"a fox"}`, `{"jobs":[{"id":7}]}`),
			toolPart("search_mcp_other", `{}`, "ignored"), textPart("Queued.")}},
	}}
	fixture := libreChatFixture{studio,
		{ID: "plain", Subject: "owner", Title: "Just Talk", UpdatedAt: start, Messages: []libreChatMessage{
			{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Hello"}, {ID: "a1", Parent: "u1", Text: "Hi"}}},
		{ID: "theirs", Subject: "someone", Title: "Their Fox", UpdatedAt: start, Messages: studio.Messages},
	}
	s := &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}, libreChat: fixture}
	since, err := s.importLibreChat(ctx, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	conversations := func() []Conversation {
		list, err := s.list(ctx, owner, 0, "", 10)
		if err != nil {
			t.Fatal(err)
		}
		return list
	}
	if got := conversations(); len(got) != 1 || got[0].ID != "fox" || got[0].Title != "Fox Pictures" || got[0].UpdatedAt != start.UnixMilli() {
		t.Fatalf("conversations = %+v", got)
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
	if len(messages) != 7 || messages[5].Turn != "a1" || messages[5].Calls[0].Function.Name != "edit_image" || messages[6].Content != legacyResult {
		t.Fatalf("messages = %+v", messages)
	}
}

func TestStudioToolNamesAsLibreChatRecordsThem(t *testing.T) {
	for _, c := range []struct {
		name, server, tool string
		legacy, studio     bool
	}{
		{"studio-generate_mcp_studio", "studio", "generate", true, true},
		{"studio-Generate_mcp_studio", "", "generate", true, true},
		{"studio-Models", "", "models", true, true},
		{"generate_mcp_studio", "studio", "generate", false, true},
		{"review_mcp_studio-next", "", "review", false, true},
		{"executeToolCode_mcp_kubernetes", "kubernetes", "", false, false},
		{"web_search", "", "", false, false},
	} {
		tool, legacy, studio := studioTool(c.name, c.server)
		if tool != c.tool || legacy != c.legacy || studio != c.studio {
			t.Errorf("%s (%s): %q %v %v", c.name, c.server, tool, legacy, studio)
		}
	}
}
