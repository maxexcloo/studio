package generation

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// AskedLoRA is a LoRA as a tool names it, at its Library strength unless it gives one.
type AskedLoRA struct {
	Name     string   `json:"name"`
	Strength *float64 `json:"strength,omitempty"`
}

// loraModel is the chosen model when it lists every named LoRA or runs in the cloud, else the
// kind's model that lists them all, of the class when one is asked for, as firstFit prefers. The
// chosen one stays when none does, for fitLoRAs to say why.
func (s Service) loraModel(ctx context.Context, a accounts.Account, kind, tier, chosen string, loras []string) (string, error) {
	edit, animate := kind == "edit", Role(kind) == RoleAnimate
	switch {
	case edit:
		kind = "image"
	case animate:
		kind = "video"
	}
	known, unoffered, err := s.offeredLoRAs(ctx, a)
	if err != nil {
		return "", err
	}
	takes := func(model string) bool {
		listed, err := s.Radiance.LoRANames(ctx, model)
		return err == nil && !slices.ContainsFunc(loras, func(name string) bool {
			return !slices.Contains(listed, name) && len(shownAs(known, unoffered, listed, name)) == 0
		})
	}
	if s.Queue.ProviderOf(kind, chosen) == provenance.ProviderCloud || takes(chosen) {
		return chosen, nil
	}
	entries, err := s.catalogue(ctx, a, kind)
	if err != nil {
		return "", err
	}
	withheld, err := s.Store.Models.Withheld(ctx, "models")
	if err != nil {
		return "", err
	}
	entries = slices.DeleteFunc(entries, func(e ModelEntry) bool {
		return e.ID == chosen || withheld[e.ID] || !e.Capabilities.LoRAs || edit && !e.Edits || animate && !e.Capabilities.StartFrame || tier != "" && e.Tier != capability.SpeedOf(tier) || !takes(e.ID)
	})
	proven, err := s.Store.Jobs.Proven(ctx, kind)
	if err != nil {
		return "", err
	}
	model, _ := firstFit(entries, proven)
	return cmp.Or(model, chosen), nil
}

// fitLoRAs refuses, before anything queues, LoRAs the model doesn't have or that Radiance says
// don't apply to it, alone or together, naming them so the assistant can choose again from the
// loras tool.
func (s Service) fitLoRAs(ctx context.Context, model string, loras []provenance.LoRA) error {
	if len(loras) == 0 {
		return nil
	}
	// A model Radiance can't list LoRAs for now is left to Radiance to judge once queued.
	loraIDs, err := s.Radiance.LoRANames(ctx, model)
	if err != nil {
		return nil
	}
	var missing, misfits []string
	for _, lora := range loras {
		switch {
		case !slices.Contains(loraIDs, lora.Name):
			missing = append(missing, lora.Name)
		default:
			if fits, known := s.Radiance.LoRAFits(ctx, model, lora.Name); known && !fits {
				misfits = append(misfits, lora.Name)
			}
		}
	}
	var problems []string
	if len(missing) > 0 {
		var models struct{ Data []struct{ ID string } }
		if raw, err := s.Radiance.Models(ctx); err == nil {
			_ = json.Unmarshal(raw, &models)
		}
		for _, name := range missing {
			if slices.ContainsFunc(models.Data, func(m struct{ ID string }) bool { return m.ID == name }) {
				problems = append(problems, name+" is a model, not a LoRA; name it in models")
				continue
			}
			problem := model + " has no LoRA named " + name
			if near := resembling(name, loraIDs); len(near) > 0 {
				problem += "; did you mean " + strings.Join(near, " or ") + "?"
			}
			problems = append(problems, problem)
		}
	}
	if len(misfits) > 0 {
		problems = append(problems, strings.Join(misfits, ", ")+" doesn't fit "+model)
	}
	if len(problems) == 0 && len(loras) > 1 {
		names := make([]string, len(loras))
		for i, lora := range loras {
			names[i] = lora.Name
		}
		if fits, known := s.Radiance.LoRAFits(ctx, model, names...); known && !fits {
			problems = append(problems, strings.Join(names, ", ")+" don't fit "+model+" together; use fewer")
		}
	}
	if len(problems) > 0 {
		return invalid(strings.Join(problems, "; ") + "; choose from the loras tool's list for this model, or leave LoRAs out")
	}
	return nil
}

// offeredLoRAs are Library's LoRA records, and the LoRAs the loras tool leaves out for an account.
func (s Service) offeredLoRAs(ctx context.Context, a accounts.Account) (libraryloras.LoRAs, map[string]bool, error) {
	known, err := libraryloras.Load(ctx, s.Store)
	if err != nil {
		return nil, nil, err
	}
	unoffered, err := libraryloras.Unoffered(ctx, s.Store, a)
	return known, unoffered, err
}

// shownAs are those of a model's listed LoRAs that Studio shows people by a name, whatever its case.
func shownAs(known libraryloras.LoRAs, unoffered map[string]bool, listed []string, name string) []string {
	return slices.DeleteFunc(slices.Clone(listed), func(id string) bool {
		return unoffered[id] || !strings.EqualFold(known.Name(id), strings.TrimSpace(name))
	})
}

// calledLoRAs are asked with each LoRA under the name the model lists it by, where a tool gave the one Studio shows
// people. A name several of the model's share is refused, naming them; any other is left for fitLoRAs to judge.
func (s Service) calledLoRAs(ctx context.Context, a accounts.Account, model string, asked []AskedLoRA) ([]AskedLoRA, error) {
	if model == "" || len(asked) == 0 {
		return asked, nil
	}
	// A model Radiance can't list LoRAs for now is left to it, as in fitLoRAs.
	listed, err := s.Radiance.LoRANames(ctx, model)
	if err != nil || !slices.ContainsFunc(asked, func(l AskedLoRA) bool { return !slices.Contains(listed, l.Name) }) {
		return asked, nil
	}
	known, unoffered, err := s.offeredLoRAs(ctx, a)
	if err != nil {
		return nil, err
	}
	out := slices.Clone(asked)
	var problems []string
	for i, l := range out {
		if slices.Contains(listed, l.Name) {
			continue
		}
		switch ids := shownAs(known, unoffered, listed, l.Name); len(ids) {
		case 0:
		case 1:
			out[i].Name = ids[0]
		default:
			problems = append(problems, fmt.Sprintf("%s has %d LoRAs called %s; name one of %s", model, len(ids), strings.TrimSpace(l.Name), strings.Join(ids, ", ")))
		}
	}
	if len(problems) > 0 {
		return nil, invalid(strings.Join(problems, "; "))
	}
	return out, nil
}

// loras are the LoRAs a tool names, each at the strength asked, else its Library record's, else
// full, as Radiance applies it. Zero leaves one out.
func loras(known libraryloras.LoRAs, asked []AskedLoRA) ([]provenance.LoRA, error) {
	var out []provenance.LoRA
	for _, lora := range asked {
		if strings.TrimSpace(lora.Name) == "" || strings.Contains(lora.Name, ":") {
			return nil, invalid("name each LoRA as the loras tool lists it")
		}
		strength := cmp.Or(known.Of(lora.Name).Strength, 1)
		if lora.Strength != nil {
			strength = *lora.Strength
		}
		out = append(out, provenance.LoRA{Name: lora.Name, Strength: strength})
	}
	if err := strengthsFit(known, out); err != nil {
		return nil, err
	}
	return slices.DeleteFunc(out, func(l provenance.LoRA) bool { return l.Strength == 0 }), nil
}

// NamedLoRAs are the LoRAs a tool names for a model, refused where it doesn't take them; nil when it
// named no list, which leaves them as they would be.
func (s Service) NamedLoRAs(ctx context.Context, a accounts.Account, model string, asked []AskedLoRA) (*[]provenance.LoRA, error) {
	if asked == nil {
		return nil, nil
	}
	asked, err := s.calledLoRAs(ctx, a, model, asked)
	if err != nil {
		return nil, err
	}
	known, err := libraryloras.Load(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	named, err := loras(known, asked)
	if err != nil {
		return nil, err
	}
	if model != "" {
		err = s.fitLoRAs(ctx, model, named)
	}
	return &named, err
}

// strengthsFit refuses, naming each, LoRA strengths outside the range their Library records give,
// else outside -2 to 2. Zero, which leaves a LoRA out, always fits.
func strengthsFit(known libraryloras.LoRAs, loras []provenance.LoRA) error {
	var problems []string
	for _, lora := range loras {
		low, high := known.Of(lora.Name).Range()
		if lora.Strength != 0 && (lora.Strength < low || lora.Strength > high) {
			problems = append(problems, fmt.Sprintf("from %s to %s for %s", strconv.FormatFloat(low, 'g', -1, 64), strconv.FormatFloat(high, 'g', -1, 64), lora.Name))
		}
	}
	if len(problems) > 0 {
		return Invalid{Rule: ruleStrength, Reason: "use a strength " + strings.Join(problems, ", ")}
	}
	return nil
}
