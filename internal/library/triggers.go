package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store"
)

// expand adds its guide's and LoRAs' negatives to a job's negative prompt and leads its prompt
// with its LoRAs' trigger words, just before it runs.
func (l library) expand(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	if err := l.negatives(ctx, a, job, params); err != nil {
		return err
	}
	return l.triggers(ctx, job.LoRATriggers, params)
}

// triggers leads the prompt with the trigger words of each LoRA the job names, in stack order,
// once each, skipping any the prompt already says. chosen maps a LoRA to the words chosen for it,
// none when empty; a LoRA it leaves out adds all of its words.
func (l library) triggers(ctx context.Context, chosen map[string][]string, params map[string]json.RawMessage) error {
	var prompt string
	var loras []json.RawMessage
	if json.Unmarshal(params["prompt"], &prompt) != nil || json.Unmarshal(params["loras"], &loras) != nil || len(loras) == 0 {
		return nil
	}
	prompt = strings.TrimSpace(prompt)
	var lead []string
	for _, raw := range loras {
		name, strength := loraOf(raw)
		if name == "" {
			continue
		}
		words, err := l.triggerWords(ctx, name, strength)
		if err != nil {
			return err
		}
		if picked, ok := chosen[name]; ok {
			words = slices.DeleteFunc(words, func(word string) bool {
				return !slices.ContainsFunc(picked, func(p string) bool { return strings.EqualFold(p, word) })
			})
		}
		for _, word := range words {
			if !saysTrigger(prompt, word) && !slices.ContainsFunc(lead, func(w string) bool { return saysTrigger(w, word) }) {
				lead = append(lead, word)
			}
		}
	}
	if len(lead) > 0 {
		params["prompt"], _ = json.Marshal(strings.Join(append(lead, prompt), ", "))
	}
	return nil
}

// loraName reads a request's LoRA name (loraOf).
func loraName(raw json.RawMessage) string {
	name, _ := loraOf(raw)
	return name
}

// loraOf reads a request's LoRA: Radiance's "name:strength", or an object with a name and
// strength. Radiance runs one without a strength at 1.
func loraOf(raw json.RawMessage) (string, float64) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		name, scale, _ := strings.Cut(text, ":")
		strength, err := strconv.ParseFloat(strings.TrimSpace(scale), 64)
		if err != nil {
			strength = 1
		}
		return strings.TrimSpace(name), strength
	}
	adapter := struct {
		Name     string
		Strength *float64
	}{}
	_ = json.Unmarshal(raw, &adapter)
	if adapter.Strength == nil {
		return strings.TrimSpace(adapter.Name), 1
	}
	return strings.TrimSpace(adapter.Name), *adapter.Strength
}

// triggerWords are the words a LoRA's record adds at a strength (triggersOf).
func (l library) triggerWords(ctx context.Context, name string, strength float64) ([]string, error) {
	e, err := get(ctx, l.Store, 0, "loras", name)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return triggersOf(e.Data, strength)
}

// triggersOf are a LoRA record's trigger words, or else its Civitai version's trained words. A
// slider adds only the word for the side its strength pulls to.
func triggersOf(record json.RawMessage, strength float64) ([]string, error) {
	var data struct {
		Slider *struct {
			Positive string `json:"positive"`
			Negative string `json:"negative"`
		} `json:"slider"`
		Triggers  []string `json:"triggers"`
		VersionID int64    `json:"versionId"`
		Civitai   struct {
			Versions []struct {
				ID           int64    `json:"id"`
				TrainedWords []string `json:"trainedWords"`
			} `json:"modelVersions"`
		} `json:"civitai"`
	}
	if err := json.Unmarshal(record, &data); err != nil {
		return nil, err
	}
	words := data.Triggers
	if data.Slider != nil {
		words = []string{data.Slider.Positive}
		if strength < 0 {
			words = []string{data.Slider.Negative}
		}
	} else if len(words) == 0 {
		for _, v := range data.Civitai.Versions {
			if v.ID == data.VersionID {
				words = v.TrainedWords
			}
		}
	}
	var out []string
	for _, word := range words {
		if word = strings.TrimSpace(word); word != "" {
			out = append(out, word)
		}
	}
	return out, nil
}

// saysTrigger reports whether text says a trigger, ignoring case and spacing, as whole words
// where the trigger starts or ends with one.
func saysTrigger(text, trigger string) bool {
	parts := strings.Fields(trigger)
	for i, part := range parts {
		parts[i] = regexp.QuoteMeta(part)
	}
	pattern := regexp.MustCompile(`(?i)` + strings.Join(parts, `\s+`))
	for _, at := range pattern.FindAllStringIndex(text, -1) {
		if !(wordRune(trigger) && wordBefore(text[:at[0]])) && !(wordBefore(trigger) && wordRune(text[at[1]:])) {
			return true
		}
	}
	return false
}

func wordRune(rest string) bool {
	r, _ := utf8.DecodeRuneInString(rest)
	return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_'
}

func wordBefore(text string) bool {
	r, _ := utf8.DecodeLastRuneInString(text)
	return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_'
}
