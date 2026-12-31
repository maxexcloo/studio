package capability

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
)

func (c Set) settings() []string {
	if !c.Generates() {
		return nil
	}
	settings := []string{"prompt"}
	if c.Negative {
		settings = append(settings, "negative_prompt")
	}
	settings = append(settings, "seed")
	if c.Kind == "video" && len(c.Samplers) > 0 {
		settings = append(settings, "sampler")
	}
	if c.Kind == "video" && len(c.Schedulers) > 0 {
		settings = append(settings, "scheduler")
	}
	return settings
}

// Describe names the settings this model's requests take, for a prompt writer.
func (c Set) Describe() string {
	text := "text"
	if c.PromptTokens > 0 {
		text = "text of at most " + strconv.Itoa(c.PromptTokens) + " tokens"
	}
	hints := map[string]string{
		"prompt": text, "negative_prompt": text, "seed": "integer, -1 for random",
		"sampler": "one of " + strings.Join(c.Samplers, ", "), "scheduler": "one of " + strings.Join(c.Schedulers, ", "),
	}
	parts := []string{}
	for _, key := range c.settings() {
		parts = append(parts, key+" ("+hints[key]+")")
	}
	return strings.Join(parts, ", ")
}

// Patch keeps the settings this model's requests take, with values of the right type, and names
// the rest. Radiance checks prompt length in tokens when the job runs.
func (c Set) Patch(settings map[string]json.RawMessage) (map[string]json.RawMessage, []string) {
	valid, ignored := map[string]json.RawMessage{}, []string{}
	for key, value := range settings {
		if slices.Contains(c.settings(), key) && c.accepts(key, value) {
			valid[key] = value
		} else {
			ignored = append(ignored, key)
		}
	}
	slices.Sort(ignored)
	return valid, ignored
}

func (c Set) accepts(key string, raw json.RawMessage) bool {
	var text string
	isText := json.Unmarshal(raw, &text) == nil && string(raw) != "null"
	switch key {
	case "prompt":
		return isText && strings.TrimSpace(text) != "" && len(text) <= 16384
	case "negative_prompt":
		return isText && len(text) <= 16384
	case "seed":
		// Only a bare JSON integer parses, never a fraction, exponent, string or null.
		_, err := strconv.ParseUint(string(raw), 10, 64)
		return err == nil || string(raw) == "-1"
	case "sampler":
		return isText && slices.Contains(c.Samplers, text)
	case "scheduler":
		return isText && slices.Contains(c.Schedulers, text)
	}
	return false
}
