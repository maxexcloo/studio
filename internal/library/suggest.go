package library

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// roleMeanings say what each role is to the text model that suggests one.
var roleMeanings = map[loras.Role]string{
	loras.RoleCharacter: "one particular person or creature",
	loras.RoleConcept:   "a kind of subject, object, garment, place or act",
	loras.RoleEdit:      "changes to a given picture",
	loras.RoleEnhancer:  "detail, realism or light",
	loras.RoleMotion:    "how a video's subject or camera moves",
	loras.RolePose:      "a stance or arrangement of bodies",
	loras.RoleSpeed:     "fewer steps",
	loras.RoleStyle:     "a medium or look",
}

// everyModel reads the whole catalogue, for picking a Radiance chat model to write with.
var everyModel = accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

// loraSuggestion is what the text model suggests for a LoRA record's fields still empty.
type loraSuggestion struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Role        string   `json:"role"`
	Triggers    []string `json:"triggers"`
	Tags        []string `json:"tags"`
}

// topTags are the training captions' most frequent tags in a safetensors header's ss_tag_frequency,
// most frequent first.
func topTags(header map[string]string, limit int) []string {
	var sets map[string]map[string]int
	if json.Unmarshal([]byte(header["ss_tag_frequency"]), &sets) != nil {
		return nil
	}
	counts := map[string]int{}
	for _, set := range sets {
		for tag, n := range set {
			counts[strings.TrimSpace(tag)] += n
		}
	}
	tags := make([]string, 0, len(counts))
	for tag := range counts {
		if tag != "" {
			tags = append(tags, tag)
		}
	}
	slices.SortFunc(tags, func(a, b string) int { return cmp.Or(counts[b]-counts[a], strings.Compare(a, b)) })
	return tags[:min(limit, len(tags))]
}

// suggestLora asks the Library's text model for what Fill Details couldn't find: a tidy name,
// a description, a role, trigger words and tags, from what the file and its source say. It answers
// nothing, without error, where no text model is set. Its name and description follow the reviewed
// records given.
func (l library) suggestLora(ctx context.Context, e records.Entry, data map[string]any, source *records.Source, header map[string]string, reviewed []string) (loraSuggestion, error) {
	if l.Assistant == nil {
		return loraSuggestion{}, nil
	}
	facts := []string{"File: " + e.ID + ".safetensors", "Name: " + e.Name}
	add := func(label string, value any) {
		if text := strings.TrimSpace(fmt.Sprint(value)); text != "" && text != "[]" && text != "<nil>" {
			facts = append(facts, label+": "+radiance.Line(text, 1500))
		}
	}
	add("Description", e.Description)
	add("Base model", data["base"])
	add("Trigger words", data["triggers"])
	add("Source", source.URL)
	add("Training title", header["ss_output_name"])
	add("Most frequent training tags", strings.Join(topTags(header, 30), ", "))
	roles, meanings := make([]string, len(loras.Roles)), make([]string, len(loras.Roles))
	for i, r := range loras.Roles {
		roles[i], meanings[i] = string(r), string(r)+" for "+roleMeanings[r]
	}
	instruction := "You fill in a LoRA's record in an image generation studio's library, from what its file and source say.\n" +
		"Reply with only a JSON object: " +
		`{"name": "<a short title in Title Case: what it is for, without the trainer, base model, rank, file size or version>", "description": "<what it does, as one phrase of three to twelve words in Australian English, without a full stop; a slider's starts Slider for and says what positive and negative do>", ` +
		`"role": "<one of ` + strings.Join(roles, ", ") + `>", "triggers": ["<the words that call it up, only where the facts give them>"], ` +
		`"tags": ["<up to six short lowercase tags for what it shows>"]}` + "\n" +
		"Roles: " + strings.Join(meanings, "; ") + ".\n" +
		"Use only what the facts say; leave a field empty rather than guess.\n"
	if len(reviewed) > 0 {
		instruction += "Write the name and description as these finished records do:\n" + strings.Join(reviewed, "\n") + "\n"
	}
	instruction += "\n" + strings.Join(facts, "\n")
	ctx = radiance.WithJob(ctx, "library-fill")
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		list := func(ctx context.Context) ([]radiance.Model, error) {
			return l.Radiance.Catalogue(ctx, l.Store.Models, everyModel)
		}
		reply, err := l.Assistant.Answer(ctx, l.Radiance, list, messages, ctx.Value(waitingKey{}) != nil)
		if errors.Is(err, radiance.ErrNoModel) {
			err = radiance.ErrUnusable
		}
		return reply, err
	}
	return radiance.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, func(s *loraSuggestion) string {
		s.Name, s.Description = strings.TrimSpace(s.Name), strings.TrimSuffix(strings.TrimSpace(s.Description), ".")
		if s.Role != "" && !slices.Contains(roles, s.Role) {
			return "role must be one of " + strings.Join(roles, ", ") + "."
		}
		s.Triggers = tidyWords(s.Triggers, 10)
		s.Tags = tidyWords(s.Tags, 6)
		return ""
	})
}

// waitingKey marks a fill a person waits on, which may load a Radiance chat model.
type waitingKey struct{}

// tidyWords trims words, drops empty and repeated ones and keeps at most limit.
func tidyWords(words []string, limit int) []string {
	out := []string{}
	for _, w := range words {
		if w = strings.TrimSpace(w); w != "" && !slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, w) }) {
			out = append(out, w)
		}
	}
	return out[:min(limit, len(out))]
}
