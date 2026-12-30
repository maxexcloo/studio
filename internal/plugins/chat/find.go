package chat

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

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

// findTool searches additional Studio tools and the person's connected tools, which a step offers
// once found. It belongs to Chat's own client, so MCP has none.
const findTool = "find_tools"

// mostFound bounds the tools one search offers.
const mostFound = 8

var findDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: findTool,
	Description: "Find additional Studio tools and the person's connected tools (names with two underscores) by what they do. Those found are offered to you from your next step.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"query":{"type":"string","description":"A few words on what the tool should do, such as \"civitai\", \"dream project\", \"settings\", or \"turn on a light\"."}},"required":["query"]}`)}}

// findTools offers the searchable tools whose names and descriptions have the most words that are or
// start with the query's, best first, marking them found. Words of one or two letters, "and" and
// "the" say nothing of a tool.
func findTools(tools map[string]plugin.Tool, raw string, found *[]string) any {
	var args struct{ Query string }
	_ = json.Unmarshal([]byte(raw), &args)
	split := func(text string) []string {
		return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	}
	words := split(args.Query)
	if len(words) == 0 {
		return map[string]string{"error": "Say what the tool should do"}
	}
	words = slices.DeleteFunc(words, func(word string) bool {
		return utf8.RuneCountInString(word) < 3 || word == "and" || word == "the"
	})
	type match struct {
		name  string
		score int
	}
	var matches []match
	for _, name := range slices.Sorted(maps.Keys(tools)) {
		text := split(name + " " + tools[name].Description)
		score := 0
		for _, word := range words {
			if slices.ContainsFunc(text, func(have string) bool { return strings.HasPrefix(have, word) }) {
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
		*found = discovered(*found, m.name)
		listed = append(listed, map[string]string{"name": m.name, "description": radiance.Truncate(tools[m.name].Description, 300)})
	}
	if len(listed) == 0 {
		return map[string]string{"error": "No matching tool found; try other words"}
	}
	return map[string]any{"found": listed}
}

// discovered adds a tool's name to the found ones unless it is there.
func discovered(found []string, name string) []string {
	if slices.Contains(found, name) {
		return found
	}
	return append(found, name)
}

// offeredTool is a tool as the model is offered it.
func offeredTool(name string, tool plugin.Tool, a store.Account) radiance.ChatTool {
	schema := tool.Schema(a.Role == store.Administrator)
	if name == "generate" {
		schema = chatSchema(schema)
	}
	return radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: name, Description: tool.Description, Parameters: schema}}
}
