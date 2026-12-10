package chat

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestWithoutResultLinksChangesOnlyTheLinks(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"Here: [the fox](https://studio.excloo.com/mcp/results/OPKYMhvtNG), done.", "Here: the fox, done."},
		{"![Pear](https://studio.excloo.com/mcp/results/rGhvlDNURe.jpg)\nNext", "Pear\nNext"},
		{"See https://studio.excloo.com/mcp/results/NwnpYssOaF and <https://studio.excloo.com/mcp/results/x_1.png>.", "See  and ."},
		{"Keep [docs](https://example.com/mcp/other) and #992.", "Keep [docs](https://example.com/mcp/other) and #992."},
		{"Plain text.", "Plain text."},
	} {
		if got := withoutResultLinks(c.in); got != c.want {
			t.Errorf("withoutResultLinks(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// An import strips dead result links from the replies it writes.
func TestDeadResultLinksGoFromImportedReplies(t *testing.T) {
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
	var account int64
	err = db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('issuer owner','Owner','administrator') RETURNING id").Scan(&account)
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Publish: func(int64, string, any) error { return nil }}

	imported := libreChatConversation{ID: "new", Subject: "owner", Title: "New", Model: "m", Messages: []libreChatMessage{
		{ID: "u1", Parent: "00000000-0000-0000-0000-000000000000", Mine: true, Text: "Make a fox"},
		{ID: "a1", Parent: "u1", Content: []libreChatPart{toolPart("generate_mcp_studio", `{}`, `{"jobs":[]}`), textPart("Here is [a fox](https://studio.excloo.com/mcp/results/OPKYMhvtNG).")}},
	}}
	s.libreChat = libreChatFixture{imported}
	if _, err := s.importLibreChat(ctx, imported.UpdatedAt); err != nil {
		t.Fatal(err)
	}
	messages, err := s.records(ctx, account, "new", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if last := messages[len(messages)-1]; last.Content != "Here is a fox." {
		t.Fatalf("imported reply: %q", last.Content)
	}
}
