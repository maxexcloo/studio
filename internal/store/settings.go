package store

import (
	"cmp"
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
)

// Settings are what made an item, by Studio's names: the request its job sent, read from
// Radiance's fields, with the references and trigger words Studio sent beside it.
type Settings struct {
	Steps      *int64   `json:"steps,omitempty"`
	Guidance   *float64 `json:"guidance,omitempty"`
	Negative   string   `json:"negative,omitempty"`
	Seed       *uint64  `json:"seed,omitempty"`
	Size       string   `json:"size,omitempty"`
	Aspect     string   `json:"aspect,omitempty"`
	Seconds    *float64 `json:"seconds,omitempty"`
	Count      *int64   `json:"count,omitempty"`
	Sampler    string   `json:"sampler,omitempty"`
	Scheduler  string   `json:"scheduler,omitempty"`
	Quality    string   `json:"quality,omitempty"`
	Resolution string   `json:"resolution,omitempty"`
	Background string   `json:"background,omitempty"`
	// Rebalance is an image model's rebalance for the run: a boolean or a preset's name.
	Rebalance any `json:"rebalance,omitempty"`
	// Strength is how far an image edit moves from its first picture, below 1 starting from it, as
	// Radiance's strength; Feather softens a masked edit's edge by that many pixels (mask_feather).
	Strength *float64 `json:"strength,omitempty"`
	Feather  *int64   `json:"feather,omitempty"`
	// GuideFrame is the video's frame its song starts at, 0 the first, as Radiance's guide_frame.
	GuideFrame *int64 `json:"guideFrame,omitempty"`
	// Instructions shape an audio model's voice or, for music, its style; Voice names the voice
	// that speaks.
	Instructions string `json:"instructions,omitempty"`
	Voice        string `json:"voice,omitempty"`
	// Sound is false for a silent clip from a cloud video model that makes sound; unset keeps its sound.
	Sound *bool `json:"sound,omitempty"`
	// Served is the pool member that ran the work, when it isn't the model asked for.
	Served string `json:"served,omitempty"`
	// Sent is the prompt Radiance ran where it differs from the one typed: enhanced, with trigger
	// words and people filled in.
	Sent string `json:"sent,omitempty"`
	// SentNegative is the negative prompt Radiance ran where it differs from the one asked for:
	// with the guide's and LoRAs' negatives added.
	SentNegative string      `json:"sentNegative,omitempty"`
	LoRAs        []LoRA      `json:"loras,omitempty"`
	References   []Reference `json:"references,omitempty"`
}

// LoRA is an adapter a run applied and its strength. Triggers are the trigger words chosen for it,
// none when empty; without them it added all of its words.
type LoRA struct {
	Name     string   `json:"name"`
	Strength float64  `json:"strength"`
	Triggers []string `json:"triggers,omitzero"`
}

// SettingsOf reads a job's settings from its request, in any shape Radiance accepts, and from what
// Studio sent beside it.
func SettingsOf(request json.RawMessage, references []Reference, triggers map[string][]string) Settings {
	var r map[string]json.RawMessage
	_ = json.Unmarshal(request, &r)
	text := func(key string) string {
		var s string
		_ = json.Unmarshal(r[key], &s)
		return s
	}
	integer := func(keys ...string) *int64 {
		for _, key := range keys {
			var n int64
			if json.Unmarshal(r[key], &n) == nil {
				return &n
			}
		}
		return nil
	}
	number := func(keys ...string) *float64 {
		for _, key := range keys {
			var n float64
			var s string
			if json.Unmarshal(r[key], &n) == nil {
				return &n
			}
			if json.Unmarshal(r[key], &s) == nil {
				if n, err := strconv.ParseFloat(s, 64); err == nil {
					return &n
				}
			}
		}
		return nil
	}
	s := Settings{Steps: integer("num_inference_steps", "steps"), Guidance: number("guidance_scale"), Negative: text("negative_prompt"),
		Seed: seedOf(r["seed"]), Size: text("size"), Aspect: text("aspect_ratio"), Seconds: number("seconds", "duration"), GuideFrame: integer("guide_frame"),
		Strength: number("strength"), Feather: integer("mask_feather"),
		Count: integer("n"), Sampler: text("sampler"), Scheduler: text("scheduler"), Quality: text("quality"),
		Resolution: text("resolution"), Background: text("background"), Instructions: text("instructions"), Voice: text("voice"), Sound: boolOf(r["generate_audio"]), Served: text("served"),
		LoRAs: LoRAsOf(r), References: references}
	_ = json.Unmarshal(r["rebalance"], &s.Rebalance)
	if spoken := SpokenOf(r); len(spoken) > 0 && len(spoken) == len(references) {
		s.References = slices.Clone(references)
		for i := range spoken {
			s.References[i].Text = spoken[i].Text
		}
	}
	for i, lora := range s.LoRAs {
		if words, ok := triggers[lora.Name]; ok {
			s.LoRAs[i].Triggers = append([]string{}, words...)
		}
	}
	return s
}

func boolOf(raw json.RawMessage) *bool {
	var b bool
	if json.Unmarshal(raw, &b) != nil {
		return nil
	}
	return &b
}

// seedOf reads a seed, which Radiance draws from the full unsigned range; a request's -1 for a
// random seed is none.
func seedOf(raw json.RawMessage) *uint64 {
	var seed uint64
	if json.Unmarshal(raw, &seed) != nil {
		return nil
	}
	return &seed
}

// LoRAsOf reads a request's active LoRAs: "name" or "name:strength" text, objects with a name and
// a strength, weight or scale, or a map of name to strength, under loras or lora.
func LoRAsOf(r map[string]json.RawMessage) []LoRA {
	raw := r["loras"]
	if raw == nil {
		raw = r["lora"]
	}
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		var weights map[string]json.RawMessage
		if json.Unmarshal(raw, &weights) == nil && weights["name"] == nil {
			for name, value := range weights {
				var strength float64
				if json.Unmarshal(value, &strength) == nil && strength != 0 {
					list = append(list, json.RawMessage(strconv.Quote(name+":"+strconv.FormatFloat(strength, 'g', -1, 64))))
				}
			}
		} else {
			list = []json.RawMessage{raw}
		}
	}
	var out []LoRA
	for _, entry := range list {
		lora := LoRA{Strength: 1}
		var text string
		if json.Unmarshal(entry, &text) == nil {
			name, strength, found := strings.Cut(text, ":")
			lora.Name = name
			if value, err := strconv.ParseFloat(strength, 64); found && err == nil {
				lora.Strength = value
			} else if found {
				lora.Name = text
			}
		} else {
			var object struct {
				Name                    string
				Enabled                 *bool
				Strength, Weight, Scale *float64
			}
			if json.Unmarshal(entry, &object) != nil || object.Enabled != nil && !*object.Enabled {
				continue
			}
			lora.Name = object.Name
			for _, value := range []*float64{object.Strength, object.Weight, object.Scale} {
				if value != nil {
					lora.Strength = *value
					break
				}
			}
		}
		if lora.Name = strings.TrimSpace(lora.Name); lora.Name != "" && lora.Strength != 0 {
			out = append(out, lora)
		}
	}
	return out
}

// Fields are the settings as the request fields of a job of the kind on the provider, without its
// references, which Studio sends itself. Only the cloud takes an aspect, a resolution and sound.
func (s Settings) Fields(kind string, provider Provider) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	set := func(key string, value any) { out[key], _ = json.Marshal(value) }
	text := map[string]string{"negative_prompt": s.Negative, "size": s.Size, "sampler": s.Sampler, "scheduler": s.Scheduler,
		"quality": s.Quality, "background": s.Background, "instructions": s.Instructions, "voice": s.Voice}
	if provider == ProviderCloud {
		text["aspect_ratio"], text["resolution"] = s.Aspect, s.Resolution
		if s.Sound != nil {
			set("generate_audio", *s.Sound)
		}
	}
	for key, value := range text {
		if value != "" {
			set(key, value)
		}
	}
	if s.Steps != nil {
		set("num_inference_steps", *s.Steps)
	}
	if s.Guidance != nil {
		set("guidance_scale", *s.Guidance)
	}
	if s.Seed != nil {
		set("seed", *s.Seed)
	}
	if kind == "image" {
		if s.Count != nil {
			set("n", *s.Count)
		}
		if s.Rebalance != nil {
			set("rebalance", s.Rebalance)
		}
		// Radiance takes these only with the picture an edit starts from, and the feather only with a
		// mask, which JobInput adds.
		if s.Strength != nil && len(s.References) > 0 {
			set("strength", *s.Strength)
		}
	}
	if kind == "upscale" && s.Strength != nil {
		set("strength", *s.Strength)
	}
	if s.Seconds != nil {
		if provider == ProviderCloud || kind == "audio" {
			set("duration", *s.Seconds)
		} else {
			set("seconds", strconv.FormatFloat(*s.Seconds, 'f', -1, 64))
		}
	}
	// Radiance takes a guide_frame only with the song it places.
	if s.GuideFrame != nil && kind == "video" && provider != ProviderCloud &&
		slices.ContainsFunc(s.References, func(r Reference) bool { return r.Role == "song" }) {
		set("guide_frame", *s.GuideFrame)
	}
	if len(s.LoRAs) > 0 {
		loras := make([]string, len(s.LoRAs))
		for i, lora := range s.LoRAs {
			loras[i] = lora.Name + ":" + strconv.FormatFloat(lora.Strength, 'g', -1, 64)
		}
		set("loras", loras)
	}
	return out
}

// JobInput is a job's request as Studio takes it from clients and tools: its settings, prompt and
// inpainting mask, an upscale's target or scale (its strength is the settings'), and what Studio does around the run. Served and
// Sent are what a run reports, so a job ignores them.
type JobInput struct {
	Settings
	Prompt string `json:"prompt,omitempty"`
	// Change is words to add to the prompt where its format takes them (h3.Append), such as the fix a
	// report asks for. The history's last step, where one was sent, then holds the prompt it makes.
	Change string `json:"change,omitempty"`
	// Mask is an image data URL painted where an edit may change its first reference.
	Mask string `json:"mask,omitempty"`
	// Target is an upscale's long side to reach; without one, Scale is how many times it grows.
	Target int `json:"target,omitempty"`
	Scale  int `json:"scale,omitempty"`
	// UpscaleAfter queues an upscale of each image the job makes, with UpscaleModel at
	// UpscaleSize ("2x", "4x" or a long side such as "2048"), else the account's defaults at 2×.
	UpscaleAfter bool   `json:"upscaleAfter,omitempty"`
	UpscaleModel string `json:"upscaleModel,omitempty"`
	UpscaleSize  string `json:"upscaleSize,omitempty"`
	// UpscaleStrength is that upscale's strength, 0 to 1, on a model that takes one, else the account's.
	UpscaleStrength *float64 `json:"upscaleStrength,omitempty"`
	// Enhance names the Improve Prompt style the prompt is rewritten with, EnhanceGuides or "off".
	Enhance string `json:"enhance,omitempty"`
	// EnhanceAddOns are the Enhance add-ons (see AddOnGuides); unset takes the account's for a prompt
	// typed in Studio, else Follow Guides alone.
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	// Speed is the job's Speed for this run, empty for radiance.gpu-use's.
	Speed string `json:"speed,omitempty"`
	// History is the steps a screen took to the prompt, ignored where none could have taken them.
	History PromptHistory `json:"history,omitempty"`
	// Characters are the saved characters the job shows, none when empty; unset takes its parent's.
	Characters []int64 `json:"characters,omitzero"`
}

// Job is the job the input asks of a kind on a provider (Radiance when blank), with its request
// in Radiance's fields.
func (in JobInput) Job(kind string, provider Provider) Job {
	provider = cmp.Or(provider, ProviderRadiance)
	request := in.Fields(kind, provider)
	set := func(key string, value any) { request[key], _ = json.Marshal(value) }
	prompt, history := in.words()
	if prompt != "" {
		set("prompt", prompt)
	}
	if in.Mask != "" {
		set("mask", in.Mask)
		if in.Feather != nil && kind == "image" {
			set("mask_feather", *in.Feather)
		}
	}
	if kind == "audio" && len(in.References) > 0 {
		spoken := make([]Spoken, len(in.References))
		for i, ref := range in.References {
			spoken[i].Text = ref.Text
		}
		set("references", spoken)
	}
	if in.Target != 0 {
		set("target", in.Target)
	}
	if in.Scale != 0 {
		set("scale", in.Scale)
	}
	body, _ := json.Marshal(request)
	job := Job{Kind: kind, Provider: provider, Request: body, References: slices.Clone(in.References), LoRATriggers: in.Triggers(),
		Enhance: in.Enhance, Speed: in.Speed, Characters: slices.Clone(in.Characters)}
	if in.UpscaleAfter {
		job.UpscaleAfter = &UpscaleAfter{in.UpscaleModel, in.UpscaleSize, in.UpscaleStrength}
	}
	if in.EnhanceAddOns != nil {
		job.EnhanceAddOns = append([]string{}, *in.EnhanceAddOns...)
	}
	if history.Valid() {
		job.History = history
	}
	return job
}

// words are the prompt as the job sends it, with its change and in the order its format has, and the
// history that ends on it.
func (in JobInput) words() (string, PromptHistory) {
	prompt := h3.Settle(h3.Append(in.Prompt, in.Change))
	n := len(in.History) - 1
	if n < 0 || prompt == in.Prompt || in.Change == "" && strings.TrimSpace(in.History[n].Prompt) != strings.TrimSpace(in.Prompt) {
		return prompt, in.History
	}
	history := slices.Clone(in.History)
	history[n].Prompt = strings.TrimSpace(prompt)
	return prompt, history
}

// Triggers are the trigger words chosen for the settings' LoRAs.
func (s Settings) Triggers() map[string][]string {
	var out map[string][]string
	for _, lora := range s.LoRAs {
		if lora.Triggers != nil {
			if out == nil {
				out = map[string][]string{}
			}
			out[lora.Name] = lora.Triggers
		}
	}
	return out
}
