package suggesting

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// LoRA is one there is to choose, and what the Library says of it.
type LoRA struct {
	Name        string   `json:"name"`
	Role        string   `json:"role"`
	Description string   `json:"description,omitempty"`
	Triggers    []string `json:"triggers,omitempty"`
}

// LoRAPick is one the writer chose, how strong and why.
type LoRAPick struct {
	Name     string
	Strength float64
	Reason   string
}

// candidatesRead is how many candidates the writer reads at most.
const candidatesRead = 200

// LoRAs chooses which of candidates help a prompt for model, best first. about is where the prompt came from and the
// person's direction.
func (w Writer) LoRAs(ctx context.Context, model, prompt, about string, candidates []LoRA) (picks []LoRAPick, by string, err error) {
	listed := make([]LoRA, len(candidates))
	for i, c := range candidates {
		c.Description, c.Triggers = prompts.MenuText(c.Description, 200), c.Triggers[:min(5, len(c.Triggers))]
		listed[i] = c
	}
	// Of a larger catalogue, those sharing most words with the prompt.
	if len(listed) > candidatesRead {
		words := strings.Fields(strings.ToLower(prompt))
		shared := func(c LoRA) int {
			text, n := strings.ToLower(c.Name+" "+c.Description+" "+strings.Join(c.Triggers, " ")), 0
			for _, word := range words {
				if len(word) > 3 && strings.Contains(text, strings.Trim(word, ".,;:!?")) {
					n++
				}
			}
			return n
		}
		slices.SortStableFunc(listed, func(x, y LoRA) int { return shared(y) - shared(x) })
		listed = listed[:candidatesRead]
	}
	data, _ := json.Marshal(listed)
	task := prompts.Lines(`You choose LoRAs (style and subject adapters) for the model `+model+`.
From the candidates only, pick at most three that clearly help the prompt, best first, at strengths from 0.6 to 1; none is fine. Give each a short reason in Australian English.`,
		prompts.JSON(`{"loras": [{"name": "<name>", "strength": 0.8, "reason": "<short reason>"}]}`), prompts.Data("the candidates"),
		"Candidates: "+string(data))
	if about != "" {
		task += prompts.ContextLead + about
	}
	picked, by, err := choosing.WriteAs(ctx, w.Texts, w.Account, w.Model, []radiance.ChatMessage{{Role: "system", Content: task}, {Role: "user", Content: prompt}}, func(*struct{ LoRAs []LoRAPick }) string { return "" })
	return slices.DeleteFunc(picked.LoRAs, func(p LoRAPick) bool {
		return !slices.ContainsFunc(listed, func(c LoRA) bool { return c.Name == p.Name })
	}), by, err
}
