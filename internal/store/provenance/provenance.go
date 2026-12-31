// Package provenance says how a thing was made, for jobs and the items they leave alike: who asked for
// it, the provider, settings, LoRAs and references it ran with, and the steps its prompt took. It reads
// and writes no table.
package provenance

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
)

// Settings are what made an item, by Studio's names: the request its job sent, read from
// Radiance's fields, with the references and trigger words Studio sent beside it.
type Settings struct {
	Steps      *int64   `json:"steps,omitempty"`
	Guidance   *float64 `json:"guidance,omitempty"`
	Negative   string   `json:"negative,omitempty"`
	Seed       *Seed    `json:"seed,omitempty"`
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

// seedOf reads a seed. Radiance draws one below 2^53, but an older item, an import or a person's own may be any
// unsigned number; a request's -1 for a random seed is none.
func seedOf(raw json.RawMessage) *Seed {
	var seed Seed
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
		set("seed", uint64(*s.Seed))
	}
	if kind == "image" {
		if s.Count != nil {
			set("n", *s.Count)
		}
		if s.Rebalance != nil {
			set("rebalance", s.Rebalance)
		}
		// Radiance takes these only with the picture an edit starts from, and the feather only with a
		// mask, which jobs.JobInput adds.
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

// Kinds are what a run makes.
var Kinds = []string{"image", "video", "audio"}

// Reference is a gallery item a job sends and the role it plays: an image job's are
// "reference"; a video's are "start", "end" or "reference" pictures, "video" or "audio" clips
// and a "song"; an audio job's are "reference" clips whose voice it clones. A muted "video" goes
// without its sound. Text is what an audio job's clip says, which its request keeps (see Spoken).
type Reference struct {
	ID    int64  `json:"id"`
	Role  string `json:"role"`
	Muted bool   `json:"muted,omitempty"`
	Text  string `json:"text,omitempty"`
}

// Spoken is one of an audio request's references in Radiance's fields: what the clip says, and the
// clip, which joins it only as the job runs.
type Spoken struct {
	Audio string `json:"audio,omitempty"`
	Text  string `json:"text"`
}

// SpokenOf reads what each of an audio request's references says, in the job's order.
func SpokenOf(request map[string]json.RawMessage) []Spoken {
	var spoken []Spoken
	_ = json.Unmarshal(request["references"], &spoken)
	return spoken
}

// Reusable are the settings a recipe keeps: those that shape any run, without one run's words,
// seed, count, references or mask, or what it was sent as.
func (s Settings) Reusable() Settings {
	s.Negative, s.Instructions, s.Seed, s.Count, s.References = "", "", nil, nil, nil
	s.Feather, s.GuideFrame, s.Served, s.Sent, s.SentNegative = nil, nil, "", "", ""
	return s
}
