package writer

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

// roleMeanings say what each role a LoRA may have is to the text model that suggests one.
var roleMeanings = map[string]string{
	"character": "one particular person or creature",
	"concept":   "a kind of subject, object, garment, place or act",
	"edit":      "changes to a given picture",
	"enhancer":  "detail, realism or light",
	"motion":    "how a video's subject or camera moves",
	"pose":      "a stance or arrangement of bodies",
	"speed":     "fewer steps",
	"style":     "a medium or look",
}

// Service asks Studio's text model.
type Service struct {
	Assistant *radiance.Assistant
	Radiance  *radiance.Client
	// Catalogue lists the models Radiance may write with.
	Catalogue func(context.Context) ([]radiance.Model, error)
}

// LoRA is what is known of a LoRA from its file, its source and its record so far.
type LoRA struct {
	ID, Name, Description string
	// Base and Triggers are as the record's data holds them, where it does.
	Base, Triggers any
	// Source is the page it came from, and Header its file's own metadata.
	Source string
	Header map[string]string
	// Roles are those its record may have, and Reviewed finished records for its own to read like, each as
	// "name: description".
	Roles, Reviewed []string
}

// Details is what the text model suggests for a LoRA record's fields still empty.
type Details struct {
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

// Suggest asks the Library's text model for what Fill Details couldn't find: a tidy name,
// a description, a role, trigger words and tags, from what the file and its source say. It answers
// nothing, without error, where no text model is set. Its name and description follow the reviewed
// records given. waiting says a person waits on it, which may load a Radiance chat model.
func (s *Service) Suggest(ctx context.Context, l LoRA, waiting bool) (Details, error) {
	if s.Assistant == nil {
		return Details{}, nil
	}
	facts := []string{"File: " + l.ID + ".safetensors", "Name: " + l.Name}
	add := func(label string, value any) {
		if text := strings.TrimSpace(fmt.Sprint(value)); text != "" && text != "[]" && text != "<nil>" {
			facts = append(facts, label+": "+radiance.Line(text, 1500))
		}
	}
	add("Description", l.Description)
	add("Base model", l.Base)
	add("Trigger words", l.Triggers)
	add("Source", l.Source)
	add("Training title", l.Header["ss_output_name"])
	add("Most frequent training tags", strings.Join(topTags(l.Header, 30), ", "))
	meanings := make([]string, len(l.Roles))
	for i, r := range l.Roles {
		meanings[i] = r + " for " + roleMeanings[r]
	}
	instruction := "You fill in a LoRA's record in an image generation studio's library, from what its file and source say.\n" +
		"Reply with only a JSON object: " +
		`{"name": "<a short title in Title Case: what it is for, without the trainer, base model, rank, file size or version>", "description": "<what it does, as one phrase of three to twelve words in Australian English, without a full stop; a slider's starts Slider for and says what positive and negative do>", ` +
		`"role": "<one of ` + strings.Join(l.Roles, ", ") + `>", "triggers": ["<the words that call it up, only where the facts give them>"], ` +
		`"tags": ["<up to six short lowercase tags for what it shows>"]}` + "\n" +
		"Roles: " + strings.Join(meanings, "; ") + ".\n" +
		"Use only what the facts say; leave a field empty rather than guess.\n"
	if len(l.Reviewed) > 0 {
		instruction += "Write the name and description as these finished records do:\n" + strings.Join(l.Reviewed, "\n") + "\n"
	}
	instruction += "\n" + strings.Join(facts, "\n")
	ctx = radiance.WithJob(ctx, "library-fill")
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		reply, err := s.Assistant.Answer(ctx, s.Radiance, s.Catalogue, messages, waiting)
		if errors.Is(err, radiance.ErrNoModel) {
			err = radiance.ErrUnusable
		}
		return reply, err
	}
	return radiance.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, func(r *Details) string {
		r.Name, r.Description = strings.TrimSpace(r.Name), strings.TrimSuffix(strings.TrimSpace(r.Description), ".")
		if r.Role != "" && !slices.Contains(l.Roles, r.Role) {
			return "role must be one of " + strings.Join(l.Roles, ", ") + "."
		}
		r.Triggers = TidyWords(r.Triggers, 10)
		r.Tags = TidyWords(r.Tags, 6)
		return ""
	})
}

// TidyWords trims words, drops empty and repeated ones and keeps at most limit.
func TidyWords(words []string, limit int) []string {
	out := []string{}
	for _, w := range words {
		if w = strings.TrimSpace(w); w != "" && !slices.ContainsFunc(out, func(o string) bool { return strings.EqualFold(o, w) }) {
			out = append(out, w)
		}
	}
	return out[:min(limit, len(out))]
}
