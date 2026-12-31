package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type LoraPick struct {
	Name string `json:"name"`
	// Title is what the Library calls it, for people.
	Title    string  `json:"title,omitempty"`
	Strength float64 `json:"strength"`
	Reason   string  `json:"reason"`
}

// loraPicks are a reply's usable LoRAs: up to three of the candidates, each once, at the strength
// its Library record gives, else the reply's, or full where that is outside what it takes.
func loraPicks(candidates []string, reply []LoraPick, known func(name string) loras.LoRA) []LoraPick {
	picks := []LoraPick{}
	for _, pick := range reply {
		if !slices.Contains(candidates, pick.Name) || slices.ContainsFunc(picks, func(p LoraPick) bool { return p.Name == pick.Name }) {
			continue
		}
		l := known(pick.Name)
		if _, high := l.Range(); pick.Strength <= 0 || pick.Strength > high {
			pick.Strength = min(1, high)
		}
		pick.Strength = cmp.Or(l.Strength, pick.Strength)
		picks = append(picks, pick)
		if len(picks) == 3 {
			break
		}
	}
	return picks
}

func (s *Service) suggestLoRAs(ctx context.Context, a accounts.Account, input Input) (Draft, error) {
	if !a.Access.Features["loras"] {
		return Draft{}, accounts.FeatureError("loras")
	}
	available, err := s.Radiance.LoRANames(ctx, input.GenerationModel)
	if err != nil {
		return Draft{}, err
	}
	k, err := loras.Load(ctx, s.Store)
	if err != nil {
		return Draft{}, err
	}
	restricted, err := loras.Unoffered(ctx, s.Store, a)
	if err != nil {
		return Draft{}, err
	}
	unused, err := s.neverLoRA(ctx, a.ID)
	if err != nil {
		return Draft{}, err
	}
	// This only adds to a draft, so a LoRA they chose for it themselves stands.
	available = slices.DeleteFunc(available, func(name string) bool { return restricted[name] || unused(name) })
	names := []string{}
	type candidate struct {
		Name        string   `json:"name"`
		Role        string   `json:"role"`
		Description string   `json:"description,omitempty"`
		Triggers    []string `json:"triggers,omitempty"`
	}
	var listed []candidate
	for _, name := range available {
		lora := k.Of(name)
		// An edit LoRA suits only a draft that edits its reference.
		if lora.Role != loras.RoleEdit || len(input.ReferenceIDs) > 0 {
			triggers := lora.Triggers()
			listed = append(listed, candidate{Name: name, Role: string(lora.Role), Description: prompts.MenuText(lora.Description, 200),
				Triggers: triggers[:min(5, len(triggers))]})
		}
	}
	// The writer reads 200 at most: of a larger catalogue, those sharing most words with the prompt.
	if len(listed) > 200 {
		words := strings.Fields(strings.ToLower(input.Prompt))
		shared := func(c candidate) int {
			text, n := strings.ToLower(c.Name+" "+c.Description+" "+strings.Join(c.Triggers, " ")), 0
			for _, word := range words {
				if len(word) > 3 && strings.Contains(text, strings.Trim(word, ".,;:!?")) {
					n++
				}
			}
			return n
		}
		slices.SortStableFunc(listed, func(x, y candidate) int { return shared(y) - shared(x) })
		listed = listed[:200]
	}
	for _, c := range listed {
		names = append(names, c.Name)
	}
	if len(names) == 0 {
		return Draft{}, nil
	}
	candidates, _ := json.Marshal(listed)
	loraInstruction := prompts.Lines(`You choose LoRAs (style and subject adapters) for the model `+input.GenerationModel+`.
From the candidates only, pick at most three that clearly help the prompt, best first, at strengths from 0.6 to 1; none is fine. Give each a short reason in Australian English.`,
		prompts.JSON(`{"loras": [{"name": "<name>", "strength": 0.8, "reason": "<short reason>"}]}`), prompts.Data("the candidates"),
		"Candidates: "+string(candidates))
	if input.Context != "" {
		loraInstruction += prompts.ContextLead + input.Context
	}
	picked, err := choosing.WriteAs(ctx, s.Texts(), a, input.Model, []radiance.ChatMessage{{Role: "system", Content: loraInstruction}, {Role: "user", Content: input.Prompt}}, func(*struct{ LoRAs []LoraPick }) string { return "" })
	if err != nil {
		return Draft{}, err
	}
	draft := Draft{LoRAs: loraPicks(names, picked.LoRAs, k.Of)}
	var chosen []string
	for i, pick := range draft.LoRAs {
		draft.LoRAs[i].Title = k.Name(pick.Name)
		chosen = append(chosen, pick.Name)
	}
	kept, err := loras.Combination(ctx, s.Store, s.Radiance, chosen, input.Prompt, input.GenerationModel)
	draft.LoRAs = slices.DeleteFunc(draft.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	return draft, err
}
