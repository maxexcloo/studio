package calls

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// enhanceTool reads and changes a chat's own Enhance. It belongs to the conversation, so Chat offers
// it itself rather than among the tools MCP shares.
const enhanceTool = "chat_enhance"

var enhanceDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: enhanceTool,
	Description: "Read or change this chat's Enhance settings, by which Studio rewrites the prompts of every later generate call before they queue. What is left out stays. Call it with nothing to read them. Change them only when the person asks for something to hold from now on; for one request, pass generate's enhance and enhance_add_ons instead.",
	Parameters: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{
"level":{"type":"string","description":"off, the default, runs prompts as you wrote them; or ` + tools.ImproveStyles + `."},
"add_ons":{"type":"array","items":{"type":"string"},"description":"Every add-on to keep on: ` + tools.EnhanceAddOns + `. [] turns them all off."},
"use_default":{"type":"boolean","description":"Go back to off, with guides followed where the account follows them, instead."}}}`)}}

// keepEnhance changes a chat's Enhance as an enhanceTool call says, and answers with what then holds.
func (s *Service) keepEnhance(ctx context.Context, account int64, c *wire.Conversation, raw string) (any, error) {
	var args struct {
		Level      *string
		AddOns     *[]string `json:"add_ons"`
		UseDefault bool      `json:"use_default"`
	}
	if raw != "" && json.Unmarshal([]byte(raw), &args) != nil || args.UseDefault && (args.AddOns != nil || args.Level != nil) {
		return map[string]string{"error": "Send level as a style's ID and add_ons as a list of IDs, or use_default alone"}, nil
	}
	change := wire.ConversationSettings{Enhance: args.Level, EnhanceAddOns: args.AddOns}
	if args.UseDefault {
		change.Enhance, change.EnhanceDefault = new(""), true
	}
	if !change.Valid() {
		return map[string]string{"error": "Send level as a style's ID and add_ons as a list of IDs, or use_default alone"}, nil
	}
	if unknown, err := s.unknownStyle(ctx, account, change); err != nil {
		return nil, err
	} else if unknown != "" {
		return map[string]string{"error": "No improve style has the ID " + unknown + "; library lists them"}, nil
	}
	// The person may have changed it since the reply began, so only what the call names is written over.
	now, err := s.conversations.Lookup(ctx, account, c.ID)
	if err == nil && (change.Enhance != nil || change.EnhanceAddOns != nil) {
		now, err = s.conversations.SetEnhance(ctx, account, c.ID, change)
	}
	if err != nil {
		return nil, err
	}
	c.Enhance, c.EnhanceAddOns = now.Enhance, now.EnhanceAddOns
	prefs, err := s.Store.Settings.Preferences(ctx, account)
	if err != nil {
		return nil, err
	}
	return map[string]any{"level": cmp.Or(c.Enhance, settings.EnhanceOff), "add_ons": prefs.ChatAddOns(c.EnhanceAddOns), "default": c.Enhance == "" && c.EnhanceAddOns == nil}, nil
}

// unknownStyle is the first level or add-on of a change that names no style the account may use, or "".
func (s *Service) unknownStyle(ctx context.Context, account int64, change wire.ConversationSettings) (string, error) {
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return "", err
	}
	level, addOns := *cmp.Or(change.Enhance, new("")), *cmp.Or(change.EnhanceAddOns, new([]string{}))
	known, kept, err := s.Styled(ctx, a, level, addOns)
	if err != nil || known == level && len(kept) == len(addOns) {
		return "", err
	}
	if known != level {
		return level, nil
	}
	return addOns[slices.IndexFunc(addOns, func(id string) bool { return !slices.Contains(kept, id) })], nil
}
