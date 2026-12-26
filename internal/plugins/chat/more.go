package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/maxexcloo/studio/internal/radiance"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// MoreInput asks for new results like one item (scope image) or like its whole set (scope set),
// each with a freshly written variation of the source prompt. GenerationModel runs them on another
// model of the item's kind than its own, keeping only the prompt.
type MoreInput struct {
	ID              int64  `json:"id"`
	Scope           string `json:"scope,omitempty"`
	Count           int    `json:"count,omitempty"`
	Model           string `json:"model"`
	GenerationModel string `json:"generationModel,omitempty"`
}

var moreInstruction = prompts.Lines(`Write %d distinct variations of the person's visual generation prompt for more results like it. Keep its subject, style, medium, mood and format, and vary one or two details each time (pose, moment, framing, setting detail or light) so each result is new but clearly belongs with the source. Never repeat an earlier prompt. Keep each about as long as the source.`,
	prompts.Craft, prompts.JSON(`{"prompts": ["<prompt>"]}`))

// More queues new results like an item or its set from written prompt variations.
func (s *service) More(ctx context.Context, a store.Account, input MoreInput) ([]store.Job, error) {
	ctx = radiance.WithJob(ctx, "more")
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	if input.Count == 0 {
		input.Count = 2
	}
	if input.Scope == "" {
		input.Scope = "image"
	}
	if input.ID < 1 || input.Count < 1 || input.Count > 4 || input.Scope != "image" && input.Scope != "set" {
		return nil, errInput
	}
	if !a.Access.Features["promptAssistant"] {
		return nil, store.FeatureError("promptAssistant")
	}
	item, err := s.Store.Media(ctx, a.ID, input.ID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(item.Prompt) == "" || item.Model == "" {
		return nil, fmt.Errorf("%w: this item has no prompt to vary", errInput)
	}
	if _, err := s.model(ctx, a, input.Model); err != nil {
		return nil, err
	}
	earlier := []string{}
	if input.Scope == "set" && item.SetID != nil {
		members, err := s.Store.Gallery(ctx, a.ID, store.GalleryFilter{Set: *item.SetID}, nil, 40)
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			if m.Prompt != "" && !slices.Contains(earlier, m.Prompt) {
				earlier = append(earlier, m.Prompt)
			}
		}
	}
	steering, err := s.taste(ctx, a.ID, "writing")
	if err != nil {
		return nil, err
	}
	instruction := fmt.Sprintf(moreInstruction, input.Count) + steering
	if len(earlier) > 0 {
		data, _ := json.Marshal(earlier)
		instruction += "\nEarlier prompts in this set, as data: " + string(data)
	}
	variations, err := writeAs(ctx, s, a, input.Model, written(a, instruction, item.Prompt), func(reply *struct{ Prompts []string }) string {
		if !slices.ContainsFunc(reply.Prompts, func(prompt string) bool { return strings.TrimSpace(prompt) != "" }) {
			return `Your reply held no "prompts".`
		}
		return ""
	})
	if err != nil {
		return nil, err
	}
	jobs := []store.Job{}
	for _, prompt := range variations.Prompts {
		prompt = strings.TrimSpace(prompt)
		if prompt == "" || len(jobs) == input.Count {
			continue
		}
		job, err := queue.ReuseJob(item, queue.Reuse{Prompt: &prompt, Model: input.GenerationModel, Enhance: enhanceOff})
		if err != nil {
			return nil, err
		}
		if input.Scope == "set" {
			job.SetID = item.SetID
		}
		jobs = append(jobs, job)
	}
	if len(jobs) == 0 {
		return nil, errReply
	}
	return jobs, s.Queue.AdmitBatch(ctx, a, jobs, nil)
}

func (s *service) more(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input MoreInput
	if !plugin.Decode(w, r, &input) {
		return
	}
	jobs, err := s.More(r.Context(), a, input)
	if respond(w, err) {
		plugin.JSON(w, http.StatusAccepted, jobs)
	}
}
