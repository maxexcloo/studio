package library

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// everyModel reads the whole catalogue, for picking a Radiance chat model to write with.
var everyModel = store.Account{Access: store.Access{AllModels: true, Features: map[string]bool{"uncensoredModels": true}}}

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
// nothing, without error, where no text model is set.
func (l library) suggestLora(ctx context.Context, e Entry, data map[string]any, source *Source, header map[string]string) (loraSuggestion, error) {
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
	roles := make([]string, len(Roles))
	for i, r := range Roles {
		roles[i] = string(r)
	}
	instruction := "You fill in a LoRA's record in an image generation studio's library, from what its file and source say.\n" +
		"Reply with only a JSON object: " +
		`{"name": "<a tidy title in Title Case, from its file name>", "description": "<one or two plain sentences on what it does>", ` +
		`"role": "<one of ` + strings.Join(roles, ", ") + `>", "triggers": ["<the words that call it up, only where the facts give them>"], ` +
		`"tags": ["<up to six short lowercase tags for what it shows>"]}` + "\n" +
		"Use only what the facts say; leave a field empty rather than guess.\n\n" + strings.Join(facts, "\n")
	if safety.Refused(safety.Described(strings.Join(facts, "\n"))) {
		return loraSuggestion{}, safety.ErrRefused
	}
	ctx = radiance.WithJob(ctx, "library-fill")
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if model, _ := l.Assistant.For(ctx); radiance.CloudModel(model) {
			if reply, ok, err := l.Assistant.AskCloud(radiance.Fit(ctx, radiance.Model{ID: model}), messages); err != nil || ok {
				return reply, err
			}
		}
		models, err := l.Radiance.Catalogue(ctx, l.Store, everyModel)
		if err != nil {
			return "", err
		}
		model, ok := l.Assistant.Local(ctx, models, "", ctx.Value(waitingKey{}) != nil)
		if !ok {
			return "", radiance.ErrUnusable
		}
		reply, err := l.Radiance.Chat(radiance.FitTo(ctx, models, model), model, messages, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	}
	return radiance.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, func(s *loraSuggestion) string {
		s.Name, s.Description = strings.TrimSpace(s.Name), strings.TrimSpace(s.Description)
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
