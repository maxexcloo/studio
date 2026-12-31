package presets

import (
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// presetActions is what chat_presets does.
var presetActions = []string{"list", "save", "delete"}

// clearable is what a preset may go back to leaving unset.
var clearable = []string{"enhance_add_ons", "temperature", "top_p"}

func (s *Service) Tool() plugin.Tool {
	return plugin.Tool{Title: "Chat Presets", Mutates: true, Asks: asksForEveryone, Call: s.call, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(presetActions...)+`,"description":"list presets, with one's whole instructions when named; save a new preset or changes to one, keeping what is left out; or delete one."},
"name":{"type":"string","description":"The preset."},
"rename":{"type":"string","description":"save: its new name."},
"everyone":{"type":"boolean","description":"save and delete: a preset offered to everyone, for administrators, instead of the user's own."},
"model":{"type":"string","description":"save: the chat model; a new preset needs one."},
"fallback_model":{"type":"string","description":"save: the chat model that answers, set up the same, where the preset's own fails or refuses; empty for none."},
"thinking":{`+plugin.Enum(settings.Thinkings...)+`,"description":"save: how long the model thinks; empty for a local model's default, and for a cloud one low in a chat and off in Studio's writing. A model that turns a level down is asked at the nearest it has."},
"instructions":{"type":"string","description":"save: standing instructions, in the user's words."},
"variety":{`+plugin.Enum(settings.Varieties...)+`,"description":"save: how varied replies are; empty for the default."},
"enhance":{"type":"string","description":"save: how Studio rewrites its chats' prompts before they queue: `+tools.ImproveStyles+`; off, the default, runs them as the chat's model wrote them."},
"enhance_add_ons":{"type":"array","items":{"type":"string"},"description":"save: its chats' Enhance add-ons: `+tools.EnhanceAddOns+`; [] for none; left out, guides alone where the account follows guides."},
"temperature":{"type":"number","minimum":0,"maximum":2,"description":"save: the sampling temperature; left out, the model's or the task's own."},
"top_p":{"type":"number","exclusiveMinimum":0,"maximum":1,"description":"save: nucleus sampling's share; left out, the model's own."},
"clear":{"type":"array","items":{`+plugin.Enum(clearable...)+`},"description":"save: settings to go back to leaving unset."},
"servers":{"type":"array","items":{"type":"string"},"description":"save: IDs of the outside MCP servers it turns on, as other presets list them."},
"uncensored":{"type":"boolean","description":"save: list it only to accounts allowed uncensored models."}`, `"action"`),
		Description: "List, save or delete chat presets, the setups a chat can start from and Studio's writing can use: a model with its fallback, thinking, instructions, variety, Enhance and sampling. The id each is listed with names it wherever a text model is given, such as textModel in preferences and settings or a writing tool's model. A user's own preset stands in for one offered to everyone by the same name. Change them only when the user asks."}
}

// asksForEveryone holds a change to the presets offered to everyone until the person allows it.
func asksForEveryone(raw json.RawMessage) bool {
	var args struct {
		Action   string `json:"action"`
		Everyone bool   `json:"everyone"`
	}
	return json.Unmarshal(raw, &args) == nil && args.Everyone && args.Action != "list"
}
