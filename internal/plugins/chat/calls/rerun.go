package calls

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
)

// Rerunnable are the tools that queue work, whose calls a person may run again from their card.
var Rerunnable = map[string]bool{"animate": true, "edit": true, "generate": true, "more_like_this": true, "reuse": true}

// Changed names, A–Z, the arguments of a call that differ from its earlier ones, which
// must be a JSON object.
func Changed(before, after json.RawMessage) ([]string, error) {
	var was, now map[string]any
	if err := json.Unmarshal(after, &now); err != nil || now == nil {
		return nil, assistant.ErrInput
	}
	_ = json.Unmarshal(before, &was)
	var changed []string
	for key, value := range now {
		if !reflect.DeepEqual(was[key], value) {
			changed = append(changed, key)
		}
	}
	for key := range was {
		if _, kept := now[key]; !kept {
			changed = append(changed, key)
		}
	}
	slices.Sort(changed)
	return changed, nil
}

// RanByPerson is a rerun's result as the model reads it, telling it the person ran the call.
func RanByPerson(result any, changed []string) string {
	note := "The person ran this call again themselves from its card in the chat."
	if len(changed) > 0 {
		note = "The person ran this call again themselves from its card in the chat, changing " + strings.Join(changed, ", ") + "."
	}
	raw, _ := json.Marshal(result)
	var fields map[string]any
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		fields = map[string]any{"result": json.RawMessage(raw)}
	}
	fields["person"] = note
	out, _ := json.Marshal(fields)
	return string(out)
}
