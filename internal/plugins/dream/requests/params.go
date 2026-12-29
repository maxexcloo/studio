// Package requests fits a card's request settings to its model, its project's limits and the account's Taste.
package requests

import (
	"cmp"
	"encoding/json"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
)

func Labels(c wire.Card) []string {
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	out := make([]string, c.Members)
	for i := range out {
		if i < len(in.Sides) {
			out[i] = in.Sides[i].Label
		}
	}
	return out
}

// Framed are the video models that can start from a picture, and end on one where roles name an end
// frame; a model without a card is left to try.
func Framed(models []string, cards map[string]queue.Capabilities, roles []string) []string {
	needsEnd := slices.Contains(roles, "end")
	return slices.DeleteFunc(slices.Clone(models), func(m string) bool {
		card, ok := cards[m]
		return ok && (!card.StartFrame || needsEnd && !card.EndFrame)
	})
}

// CompletePrompt applies Taste's Always phrases without corrupting MiniMax H3's trailing
// overall_soundscape / non_diegetic_music sections.
func CompletePrompt(s taste.Steering, prompt string) string {
	if i := strings.Index(prompt, "\noverall_soundscape:"); i >= 0 {
		cut := i
		for cut > 0 && prompt[cut-1] == '\n' {
			cut--
		}
		return s.Complete(prompt[:cut]) + prompt[cut:]
	}
	return s.Complete(prompt)
}

// Carries reports whether a request still loads every LoRA named.
func Carries(request json.RawMessage, named []string) bool {
	var params struct {
		LoRAs []wire.LoRA `json:"loras"`
	}
	_ = json.Unmarshal(request, &params)
	kept := learn.Names(params.LoRAs)
	return !slices.ContainsFunc(named, func(name string) bool { return !slices.Contains(kept, name) })
}

// DefaultNegative protects guided image models against blur and artifacts when their model
// record omits a default negative prompt.
const DefaultNegative = "blurry, low quality, artifacts"

// FitModelParams keeps carried image parameters safe for the target model: drops guidance outside
// the model's recommended range (so CFG-3 and CFG-1 models never bleed into one another) and scales
// carried sizes to the target model's native pixel budget and size multiple.
func FitModelParams(params map[string]any, card queue.Capabilities, crossModel bool) {
	if g, set := core.Number(params["guidance_scale"]); set && len(card.GuidanceRange) == 2 {
		if g < card.GuidanceRange[0] || g > card.GuidanceRange[1] {
			delete(params, "guidance_scale")
		}
	}
	size, _ := params["size"].(string)
	w, h := radiance.Size(size)
	if w <= 0 || h <= 0 {
		return
	}
	dw, dh := radiance.Size(card.DefaultSize)
	nativePixels := dw * dh
	badMultiple := card.SizeMultiple > 0 && (w%card.SizeMultiple != 0 || h%card.SizeMultiple != 0)
	overMax := card.MaxPixels > 0 && w*h > card.MaxPixels
	areaMismatch := crossModel && nativePixels > 0 && (w*h*4 < nativePixels*3 || w*h*3 > nativePixels*4)
	if badMultiple || overMax || areaMismatch {
		pixels := cmp.Or(nativePixels, w*h)
		if fitted := card.Fit(float64(w)/float64(h), pixels); fitted != "" {
			params["size"] = fitted
		}
	}
}

// clipLengths are the lengths in seconds Dream draws a clip's from, shortest first, where Settings ›
// Defaults sets none and the model's card states what it makes. The longest the card allows takes
// longerShare of the draws, so clips lean long.
var clipLengths = []float64{5, 8, 10}

const longerShare = 0.7

// longLengths are the lengths in seconds a long clip draws from, on a model whose card continues a
// clip past its usual longest; longShareFor picks how often Dream's own clips on such a model are
// long, each a scene of several beats.
var longLengths = []float64{15, 20, 30, 45}

func longShareFor(frequency string) float64 {
	switch frequency {
	case "off":
		return 0
	case "often":
		return 0.35
	default:
		return 0.2
	}
}

// LongClip makes a clip long according to frequency (off, sometimes, often), only where the model's
// card generates that length in a single window (MaxFrames) rather than rolling-window repetition.
func LongClip(params map[string]any, card queue.Capabilities, frequency string) {
	l := card.Length
	share := longShareFor(frequency)
	if l == nil || l.FPS <= 0 || share <= 0 || rand.Float64() >= share {
		return
	}
	lengths := slices.DeleteFunc(slices.Clone(longLengths), func(s float64) bool { return s*l.FPS > float64(l.MaxFrames) })
	if len(lengths) > 0 {
		params["seconds"] = strconv.Itoa(int(lengths[rand.IntN(len(lengths))]))
	}
}

// ClipSettings sets a clip's length: Settings › Models' length, else one the model's card makes
// drawn from clipLengths, unless the card carries its source's; either is cut to the longest the
// model makes. A clip drawn long stays long on a model that makes it.
func ClipSettings(params map[string]any, card queue.Capabilities, seconds int) {
	_, carried := params["seconds"]
	had, _ := core.Number(params["seconds"])
	l := card.Length
	long := func(s float64) bool {
		return s >= motion.LongSeconds && l != nil && s*l.FPS <= float64(l.MaxLongFrames)
	}
	if seconds > 0 && !long(had) {
		params["seconds"], had, carried = strconv.Itoa(seconds), float64(seconds), true
	}
	switch {
	case l == nil || l.FPS <= 0 || long(had):
	case carried && had*l.FPS > float64(l.MaxFrames):
		params["seconds"] = strconv.Itoa(int(float64(l.MaxFrames) / l.FPS))
	case !carried:
		lengths := slices.DeleteFunc(slices.Clone(clipLengths), func(s float64) bool {
			frames := s * l.FPS
			return frames > float64(l.MaxFrames) || frames < float64(l.MinFrames)
		})
		if len(lengths) > 0 {
			pick := len(lengths) - 1
			if rand.Float64() >= longerShare {
				pick = rand.IntN(len(lengths))
			}
			params["seconds"] = strconv.Itoa(int(lengths[pick]))
		}
	}
}

// WithoutUnwanted leaves out of a request's LoRAs those the person never wants or hides.
func WithoutUnwanted(params map[string]any, lean learn.Leaning) {
	entries, _ := params["loras"].([]any)
	if len(entries) == 0 {
		return
	}
	kept := slices.DeleteFunc(slices.Clone(entries), func(entry any) bool {
		name, _ := entry.(string)
		if l, ok := entry.(map[string]any); ok {
			name, _ = l["name"].(string)
		} else if i := strings.LastIndex(name, ":"); i > 0 {
			if _, err := strconv.ParseFloat(name[i+1:], 64); err == nil {
				name = name[:i]
			}
		}
		return !lean.Allows("lora:" + name)
	})
	if len(kept) == 0 {
		delete(params, "loras")
		return
	}
	params["loras"] = kept
}

// Refit drops from a finished request the LoRAs its model can't take.
func Refit(request json.RawMessage, loras library.LoRAs, prompt, family string, fits func([]string) bool) (json.RawMessage, error) {
	var params map[string]any
	if err := json.Unmarshal(request, &params); err != nil {
		return nil, err
	}
	learn.FitLoRAs(params, loras, prompt, family, fits)
	return json.Marshal(params)
}

// ApplyLimits sets a request's LoRAs (adding a favourite when none is set), ranges, size and
// transparency from a project's limits, whether or not the model's defaults name them.
func ApplyLimits(params map[string]any, p wire.Project, kind string, loraAccess bool, index int, card queue.Capabilities) {
	c := p.Constraints
	loras, _ := params["loras"].([]any)
	if c.NoLoRAs {
		loras = nil
	} else if len(c.LoRAs) > 0 {
		loras = slices.DeleteFunc(loras, func(l any) bool {
			entry, _ := l.(map[string]any)
			name, _ := entry["name"].(string)
			return !slices.Contains(c.LoRAs, name)
		})
	}
	if len(loras) == 0 && !c.NoLoRAs && loraAccess {
		for _, favourite := range p.Brief.LoRAs {
			if len(c.LoRAs) == 0 || slices.Contains(c.LoRAs, favourite) {
				loras = []any{map[string]any{"name": favourite, "weight": 1}}
				break
			}
		}
	}
	if len(loras) > 0 {
		params["loras"] = loras
	} else {
		delete(params, "loras")
		delete(params, "lora")
	}
	for name, r := range c.Ranges {
		key := wire.RangeParams[name]
		if key == "n" || (key == "seconds") != (kind == "video") {
			continue
		}
		value, known := core.Number(params[key])
		switch {
		case !known && r.Min != nil && r.Max != nil:
			value = (*r.Min + *r.Max) / 2
		case !known && r.Min != nil:
			value = *r.Min
		case !known:
			value = *r.Max
		}
		if r.Min != nil {
			value = max(value, *r.Min)
		}
		if r.Max != nil {
			value = min(value, *r.Max)
		}
		if key == "guidance_scale" {
			params[key] = math.Round(value*10) / 10
		} else if key == "seconds" {
			params[key] = strconv.Itoa(int(math.Round(value)))
		} else {
			params[key] = math.Round(value)
		}
	}
	resolutions := c.Resolutions.Of(kind)
	if len(resolutions) > 0 || len(c.Aspects) > 0 {
		delete(params, "target")
	}
	if len(resolutions) > 0 {
		params["size"] = resolutions[index%len(resolutions)]
	} else if len(c.Aspects) > 0 {
		size, _ := params["size"].(string)
		width, height := radiance.Size(cmp.Or(size, card.DefaultSize))
		if width == 0 || height == 0 {
			width, height = 1024, 1024
		}
		ratio, _ := core.ParseAspect(c.Aspects[index%len(c.Aspects)])
		params["size"] = card.Fit(ratio, width*height)
	}
	if c.Transparent != nil && kind == "image" {
		params["background"] = map[bool]string{true: "transparent", false: "opaque"}[*c.Transparent]
	}
}

// CountWithin keeps a variations count within a project's count range.
func CountWithin(count int, c wire.Constraints) int {
	r, ok := c.Ranges["count"]
	if !ok {
		return count
	}
	if r.Min != nil {
		count = max(count, int(math.Ceil(*r.Min)))
	}
	if r.Max != nil {
		count = min(count, int(*r.Max))
	}
	return max(1, min(8, count))
}
