package calls

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// memoryTool saves what the person asks Chat to remember across chats, which Settings › Models
// also edits.
const memoryTool = "memory"

var memoryDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: memoryTool,
	Description: "Save what the person asks you to remember in every later chat, such as facts about them, their projects or how they like answers, replacing what is saved. Never for what they want in pictures or video, which is Taste's, or for this chat alone.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"memory":{"type":"string","description":"Everything to remember, one short line each, including earlier lines that still hold and leaving out any they asked you to forget. Empty forgets everything."}},"required":["memory"]}`)}}

// keepMemory saves the account's memory from a memoryTool call.
func (s *Service) keepMemory(ctx context.Context, account int64, raw string) (any, error) {
	var args struct{ Memory string }
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return map[string]string{"error": "Send the memory as a string"}, nil
	}
	memory := strings.TrimSpace(args.Memory)
	if len(memory) > settings.MaxChatInstructions {
		return map[string]string{"error": "Keep the memory shorter"}, nil
	}
	patch := settings.Preferences{ChatMemory: &memory}
	prefs, err := s.Store.Settings.PatchPreferences(ctx, account, patch)
	if err != nil {
		return nil, err
	}
	settings.PreferencesPatched.Publish(s.Publish, account, prefs.Only(patch))
	return map[string]string{"saved": memory}, nil
}
