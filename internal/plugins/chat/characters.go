package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/capability"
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
	if len(ids) > capability.MaxReferences {
		return map[string]string{"error": "Keep at most four characters"}, nil
	}
	if err := s.conversations.ChangeCharacters(ctx, account, id, ids); err != nil {
		return nil, err
	}
	return map[string]any{"kept": args.Characters}, nil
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
	characters, err := s.conversations.Kept(ctx, account, id)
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
