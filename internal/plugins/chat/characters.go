package chat

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// charactersTool changes the characters a chat keeps. It belongs to the conversation, so Chat
// offers it itself rather than among the tools MCP shares.
const charactersTool = "chat_characters"

var charactersDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: charactersTool,
	Description: "Set which saved characters this chat keeps in every later generation, replacing those it keeps now. Use it only when the person asks to keep, add or drop someone from now on; for one request, pass generate's characters instead.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"characters":{"type":"array","items":{"type":"string"},"maxItems":4,"description":"Every character to keep, by the names characters lists; empty keeps none."}},"required":["characters"]}`)}}

// keepCharacters saves the characters a chat keeps from a charactersTool call.
func (s *service) keepCharacters(ctx context.Context, account int64, id, raw string) (any, error) {
	var args struct{ Characters []string }
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return map[string]string{"error": "Send the characters as a list of names"}, nil
	}
	saved, err := s.Store.Characters(ctx, account)
	if err != nil {
		return nil, err
	}
	ids := []int64{}
	for _, name := range args.Characters {
		at := slices.IndexFunc(saved, func(c store.Character) bool { return strings.EqualFold(c.Name, strings.TrimSpace(name)) })
		if at < 0 {
			return map[string]string{"error": "No character is named " + name + "; characters lists them"}, nil
		}
		if !slices.Contains(ids, saved[at].ID) {
			ids = append(ids, saved[at].ID)
		}
	}
	if len(ids) > queue.MaxReferences {
		return map[string]string{"error": "Keep at most four characters"}, nil
	}
	var c Conversation
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := setCharacters(ctx, tx, account, id, ids); err != nil {
			return err
		}
		var err error
		c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE id=? AND account_id=?", id, account))
		return err
	}); err != nil {
		return nil, err
	}
	s.changed(account, c)
	return map[string]any{"kept": args.Characters}, nil
}

// setCharacters replaces the characters a conversation keeps with those of the account's ids name.
func setCharacters(ctx context.Context, tx *sql.Tx, account int64, conversation string, ids []int64) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM chat_characters WHERE conversation_id=?", conversation); err != nil {
		return err
	}
	for _, id := range ids {
		added, err := tx.ExecContext(ctx, `INSERT INTO chat_characters(conversation_id,character_id)
			SELECT v.id,c.id FROM chat_conversations v JOIN characters c ON c.account_id=v.account_id WHERE v.account_id=? AND v.id=? AND c.id=?`,
			account, conversation, id)
		if err != nil {
			return err
		}
		if n, err := added.RowsAffected(); err != nil || n != 1 {
			return errInput
		}
	}
	return nil
}

// kept are the characters a conversation keeps, as they are saved now, in the order picked.
func (s *service) kept(ctx context.Context, account int64, id string) ([]store.Character, error) {
	c, err := s.lookup(ctx, account, id)
	if err != nil || len(c.Characters) == 0 {
		return nil, err
	}
	saved, err := s.Store.Characters(ctx, account)
	if err != nil {
		return nil, err
	}
	var out []store.Character
	for _, id := range c.Characters {
		if at := slices.IndexFunc(saved, func(c store.Character) bool { return c.ID == id }); at >= 0 {
			out = append(out, saved[at])
		}
	}
	return out, nil
}

// described lists characters by name and appearance for a writer.
func described(characters []store.Character) string {
	var b strings.Builder
	for _, c := range characters {
		b.WriteString("- " + c.Name + ": " + radiance.Line(c.Appearance, 2000) + "\n")
	}
	return b.String()
}

// keptHolds tells a model that calls tools how the characters a chat keeps reach what it makes.
const keptHolds = " Studio itself adds the kept characters' appearance and pictures to every generate call, so write prompts of what they do, where and how it looks, without describing them again, and tell several apart by a few words of their look rather than by name. " +
	"What the person asks for in a request wins: pass generate's characters as [] for a result without them, or name those it shows."

// withCharacters adds the characters a chat keeps to a generate call that doesn't say who it shows.
func (s *service) withCharacters(ctx context.Context, account int64, id, name string, arguments json.RawMessage) (json.RawMessage, error) {
	var args map[string]json.RawMessage
	if name != "generate" || json.Unmarshal(arguments, &args) != nil || args == nil {
		return arguments, nil
	}
	if said, ok := args["characters"]; ok && !bytes.Equal(said, []byte("null")) || string(args["kind"]) == `"audio"` {
		return arguments, nil
	}
	characters, err := s.kept(ctx, account, id)
	if err != nil || len(characters) == 0 {
		return arguments, err
	}
	names := make([]string, len(characters))
	for i, c := range characters {
		names[i] = c.Name
	}
	if args["characters"], err = json.Marshal(names); err != nil {
		return nil, err
	}
	return json.Marshal(args)
}
