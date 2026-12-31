package jobs

import (
	"cmp"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// JobInput is a job's request as Studio takes it from clients and tools: its settings, prompt and
// inpainting mask, an upscale's target or scale (its strength is the settings'), and what Studio does around the run. Served and
// Sent are what a run reports, so a job ignores them.
type JobInput struct {
	provenance.Settings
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
	// Enhance names the Improve Prompt style the prompt is rewritten with, settings.EnhanceGuides or "off".
	Enhance string `json:"enhance,omitempty"`
	// EnhanceAddOns are the Enhance add-ons (see settings.AddOnGuides); unset takes the account's for a prompt
	// typed in Studio, else Follow Guides alone.
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	// Speed is the job's Speed for this run, empty for radiance.gpu-use's.
	Speed string `json:"speed,omitempty"`
	// History is the steps a screen took to the prompt, ignored where none could have taken them.
	History provenance.PromptHistory `json:"history,omitempty"`
	// Characters are the saved characters the job shows, none when empty; unset takes its parent's.
	Characters []int64 `json:"characters,omitzero"`
}

// Job is the job the input asks of a kind on a provider (Radiance when blank), with its request
// in Radiance's fields.
func (in JobInput) Job(kind string, provider provenance.Provider) Job {
	provider = cmp.Or(provider, provenance.ProviderRadiance)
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
		spoken := make([]provenance.Spoken, len(in.References))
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
func (in JobInput) words() (string, provenance.PromptHistory) {
	prompt := h3.Settle(h3.Append(in.Prompt, in.Change))
	n := len(in.History) - 1
	if n < 0 || prompt == in.Prompt || in.Change == "" && strings.TrimSpace(in.History[n].Prompt) != strings.TrimSpace(in.Prompt) {
		return prompt, in.History
	}
	history := slices.Clone(in.History)
	history[n].Prompt = strings.TrimSpace(prompt)
	return prompt, history
}
