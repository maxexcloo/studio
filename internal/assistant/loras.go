package assistant

import (
	"cmp"
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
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
	var candidates []suggesting.LoRA
	for _, name := range available {
		lora := k.Of(name)
		// An edit LoRA suits only a draft that edits its reference.
		if lora.Role != loras.RoleEdit || len(input.ReferenceIDs) > 0 {
			candidates = append(candidates, suggesting.LoRA{Name: name, Role: string(lora.Role), Description: lora.Description, Triggers: lora.Triggers()})
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return Draft{}, nil
	}
	picked, by, err := s.suggester(a, input.Model).LoRAs(ctx, input.GenerationModel, input.Prompt, input.Context, candidates)
	if err != nil {
		return Draft{}, err
	}
	reply := make([]LoraPick, len(picked))
	for i, pick := range picked {
		reply[i] = LoraPick{Name: pick.Name, Strength: pick.Strength, Reason: pick.Reason}
	}
	draft := Draft{LoRAs: loraPicks(names, reply, k.Of), by: by}
	var chosen []string
	for i, pick := range draft.LoRAs {
		draft.LoRAs[i].Title = k.Name(pick.Name)
		chosen = append(chosen, pick.Name)
	}
	kept, err := loras.Combination(ctx, s.Store, s.Radiance, chosen, input.Prompt, input.GenerationModel)
	draft.LoRAs = slices.DeleteFunc(draft.LoRAs, func(p LoraPick) bool { return !slices.Contains(kept, p.Name) })
	return draft, err
}
