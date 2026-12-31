package calls

import (
	"context"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// enhanceTool reads and changes a chat's own Enhance. It belongs to the conversation, so Chat offers
// it itself rather than among the tools MCP shares.
const enhanceTool = "chat_enhance"

var enhanceDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: enhanceTool,
	Description: "Read or change this chat's Enhance settings, which hold for every later prompt of it. Call it with nothing to read them. Change them only when the person asks for something to hold from now on; for one request, pass generate's enhance and enhance_add_ons instead.",
	Parameters: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"add_ons":{"type":"array","items":{` + plugin.Enum(settings.ChatAddOns...) + `},"description":"Every add-on to keep on. guides is Follow Guides: prompts follow each model's prompting guide. [] turns them off."},
"use_default":{"type":"boolean","description":"Go back to the account's own settings instead."}}}`)}}

// keepEnhance changes a chat's Enhance as an enhanceTool call says, and answers with what then holds.
func (s *Service) keepEnhance(ctx context.Context, account int64, c *wire.Conversation, raw string) (any, error) {
	var args struct {
		AddOns     *[]string `json:"add_ons"`
		UseDefault bool      `json:"use_default"`
	}
	if raw != "" && json.Unmarshal([]byte(raw), &args) != nil || !settings.ChatAddOnsValid(args.AddOns) || args.UseDefault && args.AddOns != nil {
		return map[string]string{"error": "Send add_ons as a list of its choices, or use_default alone"}, nil
	}
	if args.AddOns != nil || args.UseDefault {
		if err := s.conversations.SetAddOns(ctx, account, c.ID, args.AddOns); err != nil {
			return nil, err
		}
		c.EnhanceAddOns = args.AddOns
	}
	prefs, err := s.Store.Settings.Preferences(ctx, account)
	if err != nil {
		return nil, err
	}
	addOns := []string{}
	if prefs.FollowsGuides(c.EnhanceAddOns) {
		addOns = append(addOns, settings.AddOnGuides)
	}
	return map[string]any{"add_ons": addOns, "account_default": c.EnhanceAddOns == nil}, nil
}
