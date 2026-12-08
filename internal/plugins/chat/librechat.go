package chat

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// libreChat reads LibreChat's conversations; Studio never writes to it.
type libreChat interface {
	// conversations are those of the people signed in with these OIDC subjects, updated at or after
	// since, each with its messages oldest first.
	conversations(ctx context.Context, subjects []string, since time.Time) ([]libreChatConversation, error)
}

type libreChatConversation struct {
	ID, Subject, Title, Model string
	UpdatedAt                 time.Time
	Messages                  []libreChatMessage
}

type libreChatMessage struct {
	Conversation string          `bson:"conversationId"`
	ID           string          `bson:"messageId"`
	Parent       string          `bson:"parentMessageId"`
	Mine         bool            `bson:"isCreatedByUser"`
	Text         string          `bson:"text"`
	Content      []libreChatPart `bson:"content"`
}

type libreChatPart struct {
	Type     string `bson:"type"`
	Text     string `bson:"text"`
	ToolCall struct {
		Name   string `bson:"name"`
		Server string `bson:"mcpServerName"`
		Args   string `bson:"args"`
		Output string `bson:"output"`
	} `bson:"tool_call"`
}

// studioTool reads a LibreChat tool call's Studio tool name, and whether an earlier Studio ran it,
// or false for another server's tool. LibreChat names an MCP tool <tool>_mcp_<server> and records
// its server, "studio"; the gateway to the earlier Studio prefixed every tool "studio-" (and some
// arrive capitalised or without the suffix).
func studioTool(name, server string) (string, bool, bool) {
	if cut := strings.LastIndex(name, "_mcp_"); cut >= 0 {
		name, server = name[:cut], cmp.Or(server, name[cut+len("_mcp_"):])
	}
	tool, earlier := strings.CutPrefix(name, "studio-")
	if server == "" && earlier {
		server = "studio"
	}
	if server != "studio" {
		return "", false, false
	}
	return strings.ToLower(tool), earlier, true
}

// earlierResult stands in for the output of a tool an earlier Studio ran, whose IDs name its records.
const earlierResult = "An earlier Studio ran this tool; its result isn't available here."

// syncLibreChat imports each Studio account's LibreChat conversations that called Studio's tools,
// at once and then each interval after the last pass finishes.
func (s *service) syncLibreChat(ctx context.Context) {
	var since time.Time
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		next, err := s.importLibreChat(ctx, since)
		if err == nil {
			since = next
		} else if ctx.Err() == nil {
			slog.Error("Import LibreChat conversations", "error", err)
		}
		timer.Reset(s.libreChatEvery)
	}
}

// importLibreChat imports the conversations changed since the last pass and returns the next
// pass's start.
func (s *service) importLibreChat(ctx context.Context, since time.Time) (time.Time, error) {
	owners := map[string]int64{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,subject FROM accounts WHERE NOT disabled AND NOT deleted")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var subject string
			if err := rows.Scan(&id, &subject); err != nil {
				return err
			}
			// An OIDC account's subject is its issuer and subject, as LibreChat's openidId has only the latter.
			if _, sub, ok := strings.Cut(subject, " "); ok {
				owners[sub] = id
			}
		}
		return rows.Err()
	})
	if err != nil || len(owners) == 0 {
		return since, err
	}
	subjects := make([]string, 0, len(owners))
	for sub := range owners {
		subjects = append(subjects, sub)
	}
	found, err := s.libreChat.conversations(ctx, subjects, since)
	if err != nil {
		return since, err
	}
	next, imported := since, 0
	for _, c := range found {
		if c.UpdatedAt.After(next) {
			next = c.UpdatedAt
		}
		messages, ok := libreChatThread(c)
		if !ok {
			continue
		}
		changed, err := s.saveLibreChat(ctx, owners[c.Subject], c, messages)
		if err != nil {
			return since, err
		}
		if changed {
			imported++
		}
	}
	slog.Info("Imported LibreChat conversations", "checked", len(found), "imported", imported)
	return next, nil
}

// libreChatThread is a conversation's newest branch that called a Studio tool, as chat messages,
// each in the turn Studio's MCP server ran its tools under (the user message's parent, LibreChat's
// {{LIBRECHAT_BODY_PARENTMESSAGEID}}), or false when no branch did. A branch ends at a leaf, a
// message without replies; LibreChat can save a user message after its reply, so the newest
// message need not end the newest branch. Calls to other MCP servers' tools are left out.
func libreChatThread(c libreChatConversation) ([]Message, bool) {
	byID, parents := map[string]libreChatMessage{}, map[string]bool{}
	for _, m := range c.Messages {
		byID[m.ID], parents[m.Parent] = m, true
	}
	for i := len(c.Messages) - 1; i >= 0; i-- {
		if parents[c.Messages[i].ID] {
			continue
		}
		var branch []libreChatMessage
		seen := map[string]bool{}
		for m, ok := c.Messages[i], true; ok && !seen[m.ID]; m, ok = byID[m.Parent] {
			branch = append([]libreChatMessage{m}, branch...)
			seen[m.ID] = true
		}
		if out, ok := libreChatBranch(branch); ok {
			return out, true
		}
	}
	return nil, false
}

// libreChatBranch converts a branch, oldest first, reporting whether it called a Studio tool.
func libreChatBranch(branch []libreChatMessage) ([]Message, bool) {
	var out []Message
	var turn string
	studio := false
	for _, m := range branch {
		if m.Mine {
			turn = m.Parent
			out = append(out, Message{Turn: turn, ChatMessage: radiance.ChatMessage{Role: "user", Content: m.Text}})
			continue
		}
		reply := radiance.ChatMessage{Role: "assistant"}
		var results []radiance.ChatMessage
		flush := func() {
			if reply.Content != "" || len(reply.Calls) > 0 {
				out = append(out, Message{Turn: turn, ChatMessage: reply})
			}
			for _, result := range results {
				out = append(out, Message{Turn: turn, ChatMessage: result})
			}
			reply, results = radiance.ChatMessage{Role: "assistant"}, nil
		}
		if len(m.Content) == 0 {
			reply.Content = m.Text
		}
		for i, part := range m.Content {
			switch part.Type {
			case "text":
				if len(reply.Calls) > 0 {
					flush()
				}
				reply.Content += part.Text
			case "tool_call":
				name, earlier, ok := studioTool(part.ToolCall.Name, part.ToolCall.Server)
				if !ok {
					continue
				}
				output := part.ToolCall.Output
				if earlier {
					output = earlierResult
				}
				studio = true
				id := m.ID + ":" + strconv.Itoa(i)
				reply.Calls = append(reply.Calls, radiance.ChatCall{ID: id, Type: "function", Function: radiance.ChatFunction{Name: name, Arguments: part.ToolCall.Args}})
				results = append(results, radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: output})
			}
		}
		flush()
	}
	return out, studio
}

// saveLibreChat writes a conversation as the account's chat, replacing its messages, unless it is
// as last imported; a chat running a reply, or another account's, is left alone. The hash is of
// LibreChat's text, before dead result links go, so stripping them changes no import.
func (s *service) saveLibreChat(ctx context.Context, account int64, c libreChatConversation, messages []Message) (bool, error) {
	data, err := json.Marshal([]any{c.Title, c.Model, messages})
	if err != nil {
		return false, err
	}
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	var saved Conversation
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var stored string
		err := tx.QueryRowContext(ctx, "SELECT hash FROM chat_librechat WHERE conversation_id=?", c.ID).Scan(&stored)
		if err == nil && stored == hash {
			return sql.ErrNoRows
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		saved, err = scan(tx.QueryRowContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,title_auto)
			VALUES (?1,?2,?3,?4,'idle','',?5,?6,0) ON CONFLICT(id) DO UPDATE SET title=?3,model=?4,turn=?5,updated_at=?6
			WHERE account_id=?2 AND status<>'running' RETURNING `+fields, c.ID, account, c.Title, c.Model, messages[len(messages)-1].Turn, c.UpdatedAt.UnixMilli()))
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM chat_messages WHERE conversation_id=?", c.ID); err != nil {
			return err
		}
		for _, m := range messages {
			if m.Role == "assistant" {
				m.Content = withoutResultLinks(m.Content)
			}
			if _, err := appendMessages(ctx, tx, Conversation{ID: c.ID, Turn: m.Turn}, Message{ChatMessage: m.ChatMessage}); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO chat_librechat VALUES (?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET hash=excluded.hash`,
			c.ID, account, hash)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	s.Publish(account, "conversation.changed", saved)
	return true, nil
}

// An earlier Studio linked results under /mcp/results/, which no longer exist: a Markdown link or
// image keeps its text, and a bare or angle-bracketed link goes.
var (
	resultLink     = regexp.MustCompile(`!?\[([^\]]*)\]\(\s*<?https?://[^\s)>]*/mcp/results/[^\s)>]*>?\s*\)`)
	bareResultLink = regexp.MustCompile(`<?https?://[^\s<>()\]]*/mcp/results/[A-Za-z0-9_.~-]*>?`)
)

// withoutResultLinks is a reply's text without its dead /mcp/results/ links, all else unchanged.
func withoutResultLinks(text string) string {
	if !strings.Contains(text, "/mcp/results/") {
		return text
	}
	return bareResultLink.ReplaceAllString(resultLink.ReplaceAllString(text, "$1"), "")
}

// stripResultLinks takes dead /mcp/results/ links out of the imported replies saved before the
// importer did, logging how many replies held them before and after.
func (s *service) stripResultLinks(ctx context.Context, tx *sql.Tx) error {
	type reply struct {
		id      int64
		content string
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, value->>'$.content' FROM chat_messages
		WHERE role='assistant' AND value->>'$.content' LIKE '%/mcp/results/%'`)
	if err != nil {
		return err
	}
	var found []reply
	for rows.Next() {
		var r reply
		if err := rows.Scan(&r.id, &r.content); err != nil {
			rows.Close()
			return err
		}
		found = append(found, r)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(found) == 0 {
		return err
	}
	left := 0
	for _, r := range found {
		stripped := withoutResultLinks(r.content)
		if strings.Contains(stripped, "/mcp/results/") {
			left++
		}
		if _, err := tx.ExecContext(ctx, "UPDATE chat_messages SET value=json_set(value,'$.content',?) WHERE id=?", stripped, r.id); err != nil {
			return err
		}
	}
	slog.Info("Stripped dead result links from imported chat replies", "before", len(found), "after", left)
	return nil
}
