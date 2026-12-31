package calls

import (
	"context"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// Answer answers a call of a tool Chat offers itself rather than among those MCP shares, reporting whether
// it is one and whether the reply now waits for the person. A search of searchable marks what it finds.
func (s *Service) Answer(ctx context.Context, account int64, c *wire.Conversation, name, arguments string, searchable map[string]plugin.Tool, found *[]string) (result any, waits, own bool, err error) {
	switch name {
	case findTool:
		result = find(searchable, arguments, found)
	case planTool:
		result = planned(arguments)
	case todayTool:
		result = today(time.Now().In(s.Zone(ctx)))
	case AskTool:
		result, waits = question(arguments)
	case standingTool:
		if result, err = s.keepInstructions(ctx, account, c.ID, arguments); err != nil {
			return nil, false, true, err
		}
		// Pictures made later in this reply keep to them too.
		if kept, ok := result.(map[string]string)["saved"]; ok {
			c.Instructions = kept
		}
	case enhanceTool:
		result, err = s.keepEnhance(ctx, account, c, arguments)
	case charactersTool:
		result, err = s.keepCharacters(ctx, account, c.ID, arguments)
	case memoryTool:
		result, err = s.keepMemory(ctx, account, arguments)
	default:
		return nil, false, false, nil
	}
	return result, waits, true, err
}
