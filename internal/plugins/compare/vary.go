package compare

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// variation builds a comparison's variants from one base run that changes along one axis:
// seed, prompt, size, model or a LoRA's strength.
type variation struct {
	Axis   string            `json:"axis"`
	Base   variantInput      `json:"base"`
	Values []json.RawMessage `json:"values"`
	LoRA   string            `json:"lora,omitempty"`
}

func (v variation) variants(provider func(kind, model string) store.Provider) ([]variantInput, error) {
	if len(v.Values) < 2 || len(v.Values) > maxVariants || v.Axis == "strength" && v.LoRA == "" {
		return nil, errInput
	}
	if provider == nil {
		provider = queue.ReusedProvider
	}
	out := make([]variantInput, 0, len(v.Values))
	for i, raw := range v.Values {
		variant := v.Base
		variant.Settings.LoRAs = slices.Clone(v.Base.Settings.LoRAs)
		var text string
		var number float64
		switch v.Axis {
		case "seed":
			var seed uint64
			if json.Unmarshal(raw, &seed) != nil {
				return nil, errInput
			}
			variant.Settings.Seed = &seed
			variant.Label = "Seed " + string(raw)
		case "prompt":
			if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" || len(text) > 16384 {
				return nil, errInput
			}
			variant.Settings.Prompt = text
			variant.Label = fmt.Sprintf("Prompt %d", i+1)
		case "size":
			if json.Unmarshal(raw, &text) != nil || text == "" || len(text) > 32 {
				return nil, errInput
			}
			variant.Settings.Size = text
			variant.Label = text
		case "model":
			if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" {
				return nil, errInput
			}
			variant.Model, variant.Label = text, text
			variant.Provider = provider(variant.Kind, text)
			// LoRAs belong to the base model's family; Grok takes none.
			if variant.Model != v.Base.Model {
				variant.Settings.LoRAs = nil
			}
		case "strength":
			if json.Unmarshal(raw, &number) != nil || number < 0 || number > 2 {
				return nil, errInput
			}
			variant.Settings.LoRAs = withStrength(variant.Settings.LoRAs, v.LoRA, number)
			variant.Label = fmt.Sprintf("%s %g", v.LoRA, number)
		default:
			return nil, errInput
		}
		out = append(out, variant)
	}
	// Variants share one seed unless the seed is what changes, so only the axis differs.
	if v.Axis != "seed" && v.Base.Settings.Seed == nil {
		var b [4]byte
		_, _ = rand.Read(b[:])
		seed := uint64(binary.BigEndian.Uint32(b[:]))
		for i := range out {
			out[i].Settings.Seed = &seed
		}
	}
	return out, nil
}

// withStrength sets one LoRA's strength, adding it when absent.
func withStrength(loras []store.LoRA, name string, strength float64) []store.LoRA {
	i := slices.IndexFunc(loras, func(l store.LoRA) bool { return l.Name == name })
	if i < 0 {
		return append(loras, store.LoRA{Name: name, Strength: strength})
	}
	loras[i].Strength = strength
	return loras
}
