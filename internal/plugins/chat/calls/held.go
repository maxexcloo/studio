package calls

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
)

// held is what the model hears of a tool call that waits for the person to allow it.
const held = "Not run yet: this tool changes things, so it waits for the person to allow it. Their answer comes as their next message; once they allow it, call it again."

// HeldResult is a held call's result as saved.
var HeldResult = map[string]string{"held": held}

// Allowance is what allowing a call lets run: an outside tool's next call, or one of Studio's own only
// with the arguments the person saw.
func Allowance(name, args string) string {
	if strings.Contains(name, "__") {
		return name
	}
	var same any
	_ = json.Unmarshal([]byte(args), &same)
	tidy, _ := json.Marshal(same)
	return name + " " + string(tidy)
}

// Asks reports whether a call of one of Studio's own tools waits for the person.
func Asks(tool plugin.Tool, args string) bool {
	return tool.Asks != nil && tool.Asks(json.RawMessage(args))
}

// Unclear reports whether a call names one argument twice in different capitals, at any depth, which
// Go reads as the same, or isn't one JSON value: what is checked, shown and run could differ.
func Unclear(args string) bool {
	if strings.TrimSpace(args) == "" {
		return false
	}
	var value any
	return json.Unmarshal([]byte(args), &value) != nil || clashes(value)
}

func clashes(value any) bool {
	switch value := value.(type) {
	case []any:
		return slices.ContainsFunc(value, clashes)
	case map[string]any:
		names := slices.Collect(maps.Keys(value))
		for i, name := range names {
			if clashes(value[name]) || slices.ContainsFunc(names[i+1:], func(other string) bool { return strings.EqualFold(name, other) }) {
				return true
			}
		}
	}
	return false
}
