package calls

import (
	"context"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Offer is the tools one round offers the account's model: those it is sent, all it may call, those
// find_tools finds and the built-in ones among them.
type Offer struct {
	Offered            []radiance.ChatTool
	Usable, Searchable map[string]plugin.Tool
	DeferredBuiltins   []string
}

// Offer picks the tools a round offers the account's model, none where it can't call them or withTools is
// false. outside are the person's connected tools, found those a search has offered and tasteOn whether
// they have Taste on for Chats.
func (s *Service) Offer(a accounts.Account, model radiance.Capabilities, withTools bool, outside map[string]plugin.Tool, found []string, tasteOn bool) Offer {
	step := Offer{Offered: []radiance.ChatTool{}, Usable: map[string]plugin.Tool{}, Searchable: map[string]plugin.Tool{}}
	if !model.Tools || !withTools {
		return step
	}
	allowedBuiltins := map[string]plugin.Tool{}
	for name, tool := range s.Tools {
		if !Allowed(name, tool, a) || tool.ReturnsImages && !model.ImageInput {
			continue
		}
		allowedBuiltins[name] = tool
	}
	deferBuiltins := len(allowedBuiltins) > fewTools
	for _, name := range slices.Sorted(maps.Keys(allowedBuiltins)) {
		tool := allowedBuiltins[name]
		step.Usable[name] = tool
		if deferBuiltins && (!coreTools[name] || name == "taste" && !tasteOn) {
			step.Searchable[name] = tool
			step.DeferredBuiltins = append(step.DeferredBuiltins, name)
			continue
		}
		offered := shown(name, tool, a)
		if deferBuiltins && rare[name] != nil {
			// Found, it stays where it was, with every argument.
			if step.Searchable[name] = further(name, tool); !slices.Contains(found, name) {
				offered = brief(name, offered)
			}
		}
		step.Offered = append(step.Offered, offered)
	}
	step.Offered = append(step.Offered, standingDefinition, enhanceDefinition, charactersDefinition, memoryDefinition, askDefinition, planDefinition, todayDefinition)
	// Past a handful, infrequent built-in and connected tools are found by search rather than all sent each step.
	manyOutside := len(outside) > fewTools
	if deferBuiltins || manyOutside {
		step.Offered = append(step.Offered, findDefinition)
	}
	for _, name := range slices.Sorted(maps.Keys(outside)) {
		step.Usable[name] = outside[name]
		step.Searchable[name] = outside[name]
		if !manyOutside {
			step.Offered = append(step.Offered, shown(name, outside[name], a))
		}
	}
	for _, name := range found {
		_, theirs := outside[name]
		if tool, ok := step.Searchable[name]; ok && rare[name] == nil && (!theirs || manyOutside) {
			step.Offered = append(step.Offered, shown(name, tool, a))
		}
	}
	return step
}

func Allowed(name string, tool plugin.Tool, a accounts.Account) bool {
	// Chat offers no destructive tool: only an MCP client asks the user before deleting work.
	if tool.MCPOnly || tool.Destructive || !tool.Allowed(a) {
		return false
	}
	switch name {
	case "ideas", "rewrite_prompt", "suggest_prompt", "suggest_negative", "inspect_image", "moodboard", "edit", "more_like_this", "recreate_prompt", "write_character":
		return a.Access.Features["promptAssistant"]
	case "suggest_loras":
		return a.Access.Features["promptAssistant"] && a.Access.Features["loras"]
	}
	return true
}

// fewTools is how many tools a step sends whole before non-core built-in or connected tools are
// discovered on demand via findTool.
const fewTools = 20

// coreTools are the Studio tools most turns may need, always offered eagerly in Chat when the full catalogue
// exceeds fewTools, but for taste where the person has it off for Chats; all other allowed tools stay callable and discoverable via findTool.
var coreTools = map[string]bool{
	"generate": true, "edit": true, "animate": true, "reuse": true, "more_like_this": true,
	"upscale": true, "models": true, "loras": true, "suggest_loras": true,
	// edit fixes the area this finds.
	"inspect_image": true,
	"search":        true, "result": true, "review": true, "queue": true, "taste": true,
}

// shown is a tool as the model is offered it.
func shown(name string, tool plugin.Tool, a accounts.Account) radiance.ChatTool {
	schema := tool.Schema(a.Role == accounts.Administrator)
	if name == "generate" {
		schema = chatSchema(schema)
	}
	return radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}}
}

func (s *Service) List(_ context.Context, a accounts.Account, _ plugin.None) (map[string]wire.ListedTool, error) {
	out := map[string]wire.ListedTool{}
	for name, tool := range s.Tools {
		if !Allowed(name, tool, a) {
			continue
		}
		schema := tool.Schema(a.Role == accounts.Administrator)
		out[name] = wire.ListedTool{ToolDefinition: radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}, Title: tool.Title, Rerun: Rerunnable[name]}
	}
	return out, nil
}
