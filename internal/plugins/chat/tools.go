package chat

import (
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// presetActions is what chat_presets does.
var presetActions = []string{"list", "save", "delete"}

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"chat_presets": {Title: "Chat Presets", Mutates: true, Asks: asksForEveryone, Call: s.presetsTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(presetActions...)+`,"description":"list presets, with one's whole instructions when named; save a new preset or changes to one, keeping what is left out; or delete one."},
"name":{"type":"string","description":"The preset."},
"rename":{"type":"string","description":"save: its new name."},
"everyone":{"type":"boolean","description":"save and delete: a preset offered to everyone, for administrators, instead of the user's own."},
"model":{"type":"string","description":"save: the chat model; a new preset needs one."},
"thinking":{`+plugin.Enum(store.Thinkings...)+`,"description":"save: how long the model thinks; empty for low on a cloud model and a local one's default."},
"instructions":{"type":"string","description":"save: standing instructions, in the user's words."},
"variety":{`+plugin.Enum(store.Varieties...)+`,"description":"save: how varied replies are; empty for the default."},
"servers":{"type":"array","items":{"type":"string"},"description":"save: IDs of the outside MCP servers it turns on, as other presets list them."},
"uncensored":{"type":"boolean","description":"save: list it only to accounts allowed uncensored models."}`, `"action"`),
			Description: "List, save or delete chat presets, the setups a new chat can start from: a model, thinking, instructions and variety. A user's own preset stands in for one offered to everyone by the same name. Change them only when the user asks."},
	}
}

// asksForEveryone holds a change to the presets offered to everyone until the person allows it.
func asksForEveryone(raw json.RawMessage) bool {
	var args struct {
		Action   string `json:"action"`
		Everyone bool   `json:"everyone"`
	}
	return json.Unmarshal(raw, &args) == nil && args.Everyone && args.Action != "list"
}
