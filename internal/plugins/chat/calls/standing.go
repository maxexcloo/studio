package calls

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// standingTool saves a chat's standing instructions. It belongs to the conversation, so Chat
// offers it itself rather than among the tools MCP shares.
const standingTool = "standing_instructions"

var standingDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: standingTool,
	Description: "Save the person's standing instructions for this chat, which reach you with every later request, replacing those saved. Use it only when they ask for something to hold from now on, such as a model, orientation, format, exclusion or a number of results for every request.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"instructions":{"type":"string","description":"Every standing instruction, one short line each, including earlier ones that still hold; name models as people read them, not by ID. Empty clears them."}},"required":["instructions"]}`)}}

// keepInstructions saves a chat's standing instructions from a standingTool call.
func (s *Service) keepInstructions(ctx context.Context, account int64, id string, raw string) (any, error) {
	var args struct{ Instructions string }
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return map[string]string{"error": "Send the instructions as a string"}, nil
	}
	instructions := strings.TrimSpace(args.Instructions)
	if len(instructions) > settings.MaxChatInstructions {
		return map[string]string{"error": "Keep the instructions shorter"}, nil
	}
	if err := s.conversations.SetInstructions(ctx, account, id, instructions); err != nil {
		return nil, err
	}
	return map[string]string{"saved": instructions}, nil
}
