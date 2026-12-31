package calls

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// rare are the arguments few requests need of the tools whose schemas are longest. Every reply sends every schema, so
// Chat's model is told only their names until it finds the tool with find_tools; the tool takes them all the same.
var rare = map[string][]string{
	"generate": {"dry_run", "guidance", "muted", "recipe_closest", "recipe_loras_only", "sampler", "scheduler", "settings", "song", "speed", "steps", "strength", "transcripts", "upscale_strength"},
	"reuse":    {"enhance_add_ons", "kind", "only", "recipe_closest", "recipe_loras_only", "set", "swap"},
	"search": {"aspects", "comparison", "discards", "families", "imported", "max_seconds", "min_seconds", "origins", "originals", "review", "seed", "sizes", "strictness", "uploads",
		"viewed"},
}

// further is a tool as find_tools knows it, whose words name its rare arguments.
func further(name string, tool plugin.Tool) plugin.Tool {
	tool.Description += " It also takes " + strings.Join(rare[name], ", ") + "."
	return tool
}

// brief is a tool offered without its rare arguments, which it names.
func brief(name string, tool radiance.ChatTool) radiance.ChatTool {
	var s map[string]json.RawMessage
	if json.Unmarshal(tool.Function.Parameters, &s) != nil {
		return tool
	}
	names, properties := ordered(s["properties"])
	held := slices.DeleteFunc(slices.Clone(rare[name]), func(argument string) bool { return properties[argument] == nil })
	if len(held) == 0 {
		return tool
	}
	s["properties"] = object(slices.DeleteFunc(names, func(argument string) bool { return slices.Contains(held, argument) }), properties)
	out, err := json.Marshal(s)
	if err != nil {
		return tool
	}
	tool.Function.Parameters = out
	tool.Function.Description += " It also takes " + strings.Join(held, ", ") + ": where the request needs one, find_tools with " + name + " says how."
	return tool
}
