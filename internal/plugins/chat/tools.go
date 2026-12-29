package chat

import (
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// presetActions is what chat_presets does.
var presetActions = []string{"list", "save", "delete"}

// clearable is the sampling a preset may go back to leaving unset.
var clearable = []string{"temperature", "top_p"}

func (s *service) tools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"chat_presets": {Title: "Chat Presets", Mutates: true, Asks: asksForEveryone, Call: s.presetsTool, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(presetActions...)+`,"description":"list presets, with one's whole instructions when named; save a new preset or changes to one, keeping what is left out; or delete one."},
"name":{"type":"string","description":"The preset."},
"rename":{"type":"string","description":"save: its new name."},
"everyone":{"type":"boolean","description":"save and delete: a preset offered to everyone, for administrators, instead of the user's own."},
"model":{"type":"string","description":"save: the chat model; a new preset needs one."},
"fallback_model":{"type":"string","description":"save: the chat model that answers, set up the same, where the preset's own fails or refuses; empty for none."},
"thinking":{`+plugin.Enum(store.Thinkings...)+`,"description":"save: how long the model thinks; empty for low on a cloud model and a local one's default."},
"instructions":{"type":"string","description":"save: standing instructions, in the user's words."},
"variety":{`+plugin.Enum(store.Varieties...)+`,"description":"save: how varied replies are; empty for the default."},
"temperature":{"type":"number","minimum":0,"maximum":2,"description":"save: the sampling temperature; left out, the model's or the task's own."},
"top_p":{"type":"number","exclusiveMinimum":0,"maximum":1,"description":"save: nucleus sampling's share; left out, the model's own."},
"clear":{"type":"array","items":{`+plugin.Enum(clearable...)+`},"description":"save: sampling to go back to leaving unset."},
"servers":{"type":"array","items":{"type":"string"},"description":"save: IDs of the outside MCP servers it turns on, as other presets list them."},
"uncensored":{"type":"boolean","description":"save: list it only to accounts allowed uncensored models."}`, `"action"`),
			Description: "List, save or delete chat presets, the setups a chat can start from and Studio's writing can use: a model with its fallback, thinking, instructions, variety and sampling. The id each is listed with names it wherever a text model is given, such as textModel in preferences and settings or a writing tool's model. A user's own preset stands in for one offered to everyone by the same name. Change them only when the user asks."},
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
