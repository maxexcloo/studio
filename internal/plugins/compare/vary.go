package compare

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"maps"
	"strconv"
	"strings"
)

// variation builds a comparison's variants from one base run that changes along one axis:
// seed, prompt, size, model or a LoRA's strength.
type variation struct {
	Axis   string            `json:"axis"`
	Base   variantInput      `json:"base"`
	Values []json.RawMessage `json:"values"`
	LoRA   string            `json:"lora,omitempty"`
}

func (v variation) variants() ([]variantInput, error) {
	if len(v.Values) < 2 || len(v.Values) > maxVariants || v.Axis == "strength" && v.LoRA == "" {
		return nil, errInput
	}
	out := make([]variantInput, 0, len(v.Values))
	for i, raw := range v.Values {
		variant := v.Base
		variant.Settings = maps.Clone(v.Base.Settings)
		if variant.Settings == nil {
			variant.Settings = map[string]json.RawMessage{}
		}
		var text string
		var number float64
		switch v.Axis {
		case "seed":
			seed, err := strconv.ParseInt(string(raw), 10, 64)
			if err != nil || seed < 0 {
				return nil, errInput
			}
			variant.Settings["seed"] = raw
			variant.Label = "Seed " + string(raw)
		case "prompt":
			if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" || len(text) > 16384 {
				return nil, errInput
			}
			variant.Settings["prompt"] = raw
			variant.Label = fmt.Sprintf("Prompt %d", i+1)
		case "size":
			if json.Unmarshal(raw, &text) != nil || text == "" || len(text) > 32 {
				return nil, errInput
			}
			variant.Settings["size"] = raw
			variant.Label = text
		case "model":
			if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" {
				return nil, errInput
			}
			variant.Model, variant.Label = text, text
			variant.Kind = strings.TrimPrefix(variant.Kind, "cloud.")
			if strings.HasPrefix(text, "grok-imagine-") {
				variant.Kind = "cloud." + variant.Kind
			}
			// LoRAs belong to the base model's family; Grok takes none.
			if variant.Model != v.Base.Model {
				delete(variant.Settings, "loras")
			}
		case "strength":
			if json.Unmarshal(raw, &number) != nil || number < 0 || number > 2 {
				return nil, errInput
			}
			loras, err := withStrength(variant.Settings["loras"], v.LoRA, number)
			if err != nil {
				return nil, err
			}
			variant.Settings["loras"] = loras
			variant.Label = fmt.Sprintf("%s %g", v.LoRA, number)
		default:
			return nil, errInput
		}
		out = append(out, variant)
	}
	// Variants share one seed unless the seed is what changes, so only the axis differs.
	if v.Axis != "seed" {
		if _, set := v.Base.Settings["seed"]; !set {
			var b [4]byte
			_, _ = rand.Read(b[:])
			seed := json.RawMessage(strconv.FormatUint(uint64(binary.BigEndian.Uint32(b[:])), 10))
			for i := range out {
				out[i].Settings["seed"] = seed
			}
		}
	}
	return out, nil
}

// withStrength sets one LoRA's strength in a Radiance loras list of "name:strength" strings or
// {name, strength} objects, adding it when absent.
func withStrength(raw json.RawMessage, name string, strength float64) (json.RawMessage, error) {
	var list []json.RawMessage
	if len(raw) > 0 && json.Unmarshal(raw, &list) != nil {
		return nil, errInput
	}
	entry, _ := json.Marshal(fmt.Sprintf("%s:%g", name, strength))
	found := false
	for i, item := range list {
		var text string
		var object map[string]json.RawMessage
		switch {
		case json.Unmarshal(item, &text) == nil:
			if n, _, _ := strings.Cut(text, ":"); n == name {
				list[i], found = entry, true
			}
		case json.Unmarshal(item, &object) == nil:
			var n string
			_ = json.Unmarshal(object["name"], &n)
			if n == name {
				object["strength"], _ = json.Marshal(strength)
				delete(object, "weight")
				delete(object, "scale")
				list[i], _ = json.Marshal(object)
				found = true
			}
		}
	}
	if !found {
		list = append(list, entry)
	}
	return json.Marshal(list)
}
