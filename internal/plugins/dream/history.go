package dream

import (
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// wroteBy keeps on a card the model that wrote its prompt, where one did.
func (c *card) wroteBy(writers *radiance.Writers) {
	var in inputs
	if writer := writers.Last(); writer != "" && json.Unmarshal(c.Inputs, &in) == nil {
		in.Writer = writer
		c.Inputs, _ = json.Marshal(in)
	}
}

// history is the steps that led to the prompt of a card's member before Taste finishes it: those of
// the item whose prompt it runs or changes, else Dream's own idea, then what its writer made of it.
func (c card) history(in inputs, member int, source store.Media, made store.PromptHistory, project, negative string) store.PromptHistory {
	prompt := c.Prompt
	if member < len(in.Prompts) {
		prompt = in.Prompts[member]
	}
	rewritten := len(in.Prompts) > 0
	guide := ""
	if len(in.Guides) > 0 {
		guide = in.Guides[min(member, len(in.Guides)-1)]
	}
	detail := func(lead string) string { return strings.Trim(lead+" · "+guide, " ·") }
	var idea store.PromptHistory
	if member < len(in.Ideas) && in.Ideas[member].Prompt != "" {
		idea = store.PromptHistory{in.Ideas[member]}
	}
	var led store.PromptHistory
	if from := strings.TrimSpace(source.Prompt); from != "" && (c.Source == "change" || c.Source == "remaster" || from == strings.TrimSpace(c.Prompt)) {
		led = made.LedTo(source.Prompt, negative)
		rewritten = true
	} else if rewritten {
		led = store.PromptHistory{{Step: store.StepDream, Detail: project, Prompt: c.Prompt}}
	} else {
		led = store.PromptHistory{{Step: store.StepDream, Model: in.Writer, Detail: detail(project), Prompt: prompt}}
	}
	for i := range led {
		led[i].Negative = strings.TrimSpace(negative)
	}
	if !rewritten {
		return append(idea, led...)
	}
	led = append(led, idea...)
	kind := store.StepVaried
	switch {
	case c.Source == "change":
		kind = store.StepChanged
	case c.Source == "remaster", c.Axis == "model":
		kind = store.StepAdapted
	}
	return led.With(store.PromptStep{Step: kind, Model: in.Writer, Detail: detail(in.Change), Prompt: prompt, Negative: negative})
}
