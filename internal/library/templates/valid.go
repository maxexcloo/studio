package templates

import (
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
)

// Valid checks what a template's record says, for one about to be saved.
func Valid(e *records.Entry) error {
	var style struct {
		Kind              string
		Modifier, Dynamic bool
		Group             TemplateGroup
		Pick, Open, Fresh bool
		Needs             Need
		Opposes, Aspect   string
		Speech            Speech
	}
	if json.Unmarshal(e.Data, &style) != nil {
		return records.ErrInvalid
	}
	groups, grouped := folders[style.Kind]
	switch {
	case style.Group != "" && !slices.Contains(groups, style.Group), grouped && style.Group == "" && !style.Modifier && !e.Uncensored && !style.Open:
		return errFolder
	case style.Needs != "" && !slices.Contains(style.Needs.Choices(), style.Needs):
		return plugin.InputError("Needs is cuts or sound")
	case style.Speech != "" && !slices.Contains(style.Speech.Choices(), style.Speech):
		return plugin.InputError("Speech is open, talk, silent or asked")
	case len(style.Opposes) > records.MaxEntryID || style.Opposes != "" && style.Opposes == e.ID:
		return plugin.InputError("A modifier opposes another modifier, by its ID")
	case style.Pick && (style.Group == "" || style.Modifier):
		return plugin.InputError("Only a template in a folder can pick from it")
	}
	if _, ok := capability.Ratio(style.Aspect); style.Aspect != "" && !ok {
		return plugin.InputError("Give the shape as width:height, such as 9:16")
	}
	return nil
}
