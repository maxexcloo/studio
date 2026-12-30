package preparing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Expand adds its guide's and LoRAs' negatives to a job's negative prompt and leads its prompt
// with its LoRAs' trigger words, just before it runs.
func (s *Service) Expand(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	if err := s.negatives(ctx, a, job, params); err != nil {
		return err
	}
	used, err := s.triggers(ctx, job.LoRATriggers, params)
	if err != nil {
		return err
	}
	parts := jobrequest.ClipParts(params)
	for i := range parts {
		part := maps.Clone(params)
		part["prompt"], _ = json.Marshal(parts[i].Prompt)
		inPart, err := s.triggers(ctx, job.LoRATriggers, part)
		if err != nil {
			return err
		}
		for _, name := range inPart {
			if !slices.Contains(used, name) {
				used = append(used, name)
			}
		}
		_ = json.Unmarshal(part["prompt"], &parts[i].Prompt)
	}
	if len(parts) > 0 {
		jobrequest.SetClipParts(params, parts)
	}
	prompthistory.Note(job, params, provenance.StepTriggers, "", strings.Join(used, ", "))
	return nil
}

// triggers leads the prompt with the trigger words of each LoRA the job names, in stack order,
// once each, skipping any the prompt already says. chosen maps a LoRA to the words chosen for it,
// none when empty; a LoRA it leaves out adds all of its words. It returns the names of those whose
// words it added.
func (s *Service) triggers(ctx context.Context, chosen map[string][]string, params map[string]json.RawMessage) ([]string, error) {
	var prompt string
	loras := provenance.LoRAsOf(params)
	if json.Unmarshal(params["prompt"], &prompt) != nil || len(loras) == 0 {
		return nil, nil
	}
	prompt = strings.TrimSpace(prompt)
	var lead, used []string
	for _, lora := range loras {
		name, before := lora.Name, len(lead)
		words, err := s.triggerWords(ctx, name, lora.Strength)
		if err != nil {
			return nil, err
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
		if len(lead) > before {
			used = append(used, s.Store.Models.LibraryName(ctx, "lora", name))
		}
	}
	if len(lead) > 0 {
		params["prompt"], _ = json.Marshal(strings.Join(append(lead, prompt), ", "))
	}
	return used, nil
}

// triggerWords are the words a LoRA's record adds at a strength (triggersOf).
func (s *Service) triggerWords(ctx context.Context, name string, strength float64) ([]string, error) {
	e, err := records.Get(ctx, s.Store, 0, "loras", name)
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
	trigger = strings.TrimSpace(trigger)
	parts := strings.Fields(trigger)
	if len(parts) == 0 {
		return false
	}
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
