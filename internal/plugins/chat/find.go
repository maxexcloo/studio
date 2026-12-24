package chat

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// fewTools is how many of the person's connected tools a step sends whole; past it, they are
// found with findTool.
const fewTools = 20

// findTool searches the person's connected tools, which a step offers once found. It belongs to
// Chat's own client, so MCP has none.
const findTool = "find_tools"

// mostFound bounds the tools one search offers.
const mostFound = 8

var findDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: findTool,
	Description: "Find the person's connected tools (names with two underscores) by what they do. Those found are offered to you from your next step.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string","description":"A few words on what the tool should do, such as \"turn on a light\"."}},"required":["query"]}`)}}

// findTools offers the connected tools whose names and descriptions share the most words with the
// query, best first, marking them found.
func findTools(tools map[string]plugin.Tool, raw string, found map[string]bool) any {
	var args struct{ Query string }
	_ = json.Unmarshal([]byte(raw), &args)
	words := strings.Fields(strings.ToLower(args.Query))
	if len(words) == 0 {
		return map[string]string{"error": "Say what the tool should do"}
	}
	type match struct {
		name  string
		score int
	}
	var matches []match
	for _, name := range slices.Sorted(maps.Keys(tools)) {
		text := strings.ToLower(strings.NewReplacer("_", " ", ".", " ").Replace(name) + " " + tools[name].Description)
		score := 0
		for _, word := range words {
			if strings.Contains(text, word) {
				score++
			}
		}
		if score > 0 {
			matches = append(matches, match{name, score})
		}
	}
	slices.SortStableFunc(matches, func(a, b match) int { return cmp.Compare(b.score, a.score) })
	listed := []map[string]string{}
	for _, m := range matches[:min(len(matches), mostFound)] {
		found[m.name] = true
		listed = append(listed, map[string]string{"name": m.name, "description": radiance.Truncate(tools[m.name].Description, 300)})
	}
	if len(listed) == 0 {
		return map[string]string{"error": "No connected tool matches; try other words"}
	}
	return map[string]any{"found": listed}
}
