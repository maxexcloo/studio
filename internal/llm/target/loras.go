package target

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/wording"
)

// LoRASelection formats instructions for loaded and optional candidate LoRAs.
func LoRASelection(loaded, offered []string) string {
	var parts []string
	if len(loaded) > 0 {
		parts = append(parts, "Loaded LoRAs, each to be used by its own guide:\n- "+strings.Join(loaded, "\n- "))
	}
	if len(offered) > 0 {
		parts = append(parts, "Optional LoRAs, each made for this model. Load by ID one that fits, or two that serve different roles, or none. Follow a chosen LoRA's guide, and where it brings a character, concept, motion or pose, build what happens around that:\n- "+strings.Join(offered, "\n- "))
	}
	return strings.Join(parts, "\n")
}

// LeadLoRAs has the loaded LoRAs named decide what is shown, or is "" without any.
func LeadLoRAs(ids []string) string {
	if len(ids) == 0 {
		return ""
	}
	return "This is made to show what " + strings.Join(ids, " and ") + " can do: let what is given for it above decide the subject, framing and action, use its trigger words, and fit everything else around them."
}

// loraCharacters bounds what a writer is told of a LoRA.
const loraCharacters = 1200

// LoRA is what the Library says of a LoRA: its record's Guidance, and the Guide kept for it apart.
type LoRA struct {
	Name, Description, Role        string
	SliderPositive, SliderNegative string
	Triggers                       []string
	Guidance, Guide                string
}

// Summary builds the concise brief passed to writers: name, description, role, slider poles or trigger
// words, and any prompting guidance from the LoRA record or guides table.
func (l LoRA) Summary() string {
	head := strings.TrimSpace(l.Name)
	if desc := strings.TrimSpace(l.Description); desc != "" {
		head = strings.TrimSpace(head + ": " + desc)
	}
	var parts []string
	if head != "" {
		parts = append(parts, head)
	}
	if l.Role != "" {
		parts = append(parts, "role: "+l.Role)
	}
	if l.SliderPositive != "" || l.SliderNegative != "" {
		var poles []string
		if l.SliderPositive != "" {
			poles = append(poles, `positive "`+l.SliderPositive+`"`)
		}
		if l.SliderNegative != "" {
			poles = append(poles, `negative "`+l.SliderNegative+`"`)
		}
		parts = append(parts, "slider: "+strings.Join(poles, ", "))
	} else {
		var triggers []string
		seen := map[string]bool{}
		for _, t := range l.Triggers {
			t = strings.TrimSpace(t)
			key := strings.ToLower(t)
			if t != "" && !seen[key] {
				seen[key] = true
				triggers = append(triggers, t)
			}
		}
		if len(triggers) > 0 {
			parts = append(parts, "triggers: "+strings.Join(triggers, ", "))
		}
	}
	var guidance []string
	if g := strings.TrimSpace(l.Guidance); g != "" {
		guidance = append(guidance, g)
	}
	if g := strings.TrimSpace(l.Guide); g != "" && !slices.Contains(guidance, g) {
		guidance = append(guidance, g)
	}
	if len(guidance) > 0 {
		parts = append(parts, "prompting guide: "+strings.Join(guidance, " "))
	}
	return wording.Line(strings.Join(parts, "; "), loraCharacters)
}
