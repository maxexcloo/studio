package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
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

var moreInstruction = prompts.Lines(
	`Write %d strongly varied reimaginings inspired by the person's visual generation prompt. Keep the core subject, visual appeal, medium and format, while changing multiple elements each time — setting or location, pose or action, camera framing or angle, wardrobe or props, lighting and mood — so every result feels like a fresh shoot rather than a minor edit of the source. Avoid repeating phrasing, poses, settings or compositions from the source or from each other. Never repeat an earlier prompt. Keep each about as long as the source.`,
	`First plan: in "plan", name %d distinct directions in a few words each (each with a different setting, action/pose, framing and lighting). Then write one prompt for each direction in "prompts", in order.`,
	prompts.Craft, prompts.JSON(`{"plan": ["<short direction>"], "prompts": ["<prompt>"]}`),
)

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
	earlier, err := s.earlierMorePrompts(ctx, a.ID, item, input.Scope)
	if err != nil {
		return nil, err
	}
	steering, err := s.taste(ctx, a.ID, "writing")
	if err != nil {
		return nil, err
	}
	rng := seeded()
	scenes, err := s.scenes(ctx, a.ID, rng, input.Count)
	if err != nil {
		return nil, err
	}
	cues := prompts.SceneCues(rng, scenes, prompts.Compositions, prompts.Lighting, prompts.Moods)
	instruction := fmt.Sprintf(moreInstruction, input.Count, input.Count) + steering +
		"\nOne line of drawn choices for each prompt, in order: set each in its line's place with its line's activity, and adapt them only where they clash with the subject:\n" + strings.Join(cues, "\n")
	if len(earlier) > 0 {
		data, _ := json.Marshal(earlier)
		instruction += "\nEarlier prompts already made, as data: " + string(data)
	}
	variations, err := writeAs(ctx, s, a, input.Model, written(a, instruction, item.Prompt), func(reply *struct{ Prompts []string }) string {
		return validateMorePrompts(item.Prompt, earlier, reply.Prompts, input.Count)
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

// earlierMorePrompts gathers prompts already made from item (its direct children and set siblings)
// so repeated More Like This runs stay fresh.
func (s *service) earlierMorePrompts(ctx context.Context, account int64, item store.Media, scope string) ([]string, error) {
	earlier := []string{}
	add := func(p string) {
		p = strings.TrimSpace(p)
		if p == "" || strings.EqualFold(p, strings.TrimSpace(item.Prompt)) || slices.Contains(earlier, p) {
			return
		}
		earlier = append(earlier, p)
	}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT prompt FROM media WHERE account_id=? AND parent_id=? AND deleted_at IS NULL AND prompt<>'' ORDER BY created_at DESC LIMIT 16`, account, item.ID)
		if err != nil {
			return err
		}
		list, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var p string
			return p, rows.Scan(&p)
		})
		for _, p := range list {
			add(p)
		}
		return err
	}); err != nil {
		return nil, err
	}
	if item.SetID != nil {
		limit := 16
		if scope == "set" {
			limit = 40
		}
		members, err := s.Store.Gallery(ctx, account, store.GalleryFilter{Set: *item.SetID}, nil, limit)
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			add(m.Prompt)
		}
	}
	return earlier, nil
}

// validateMorePrompts rejects empty replies, near-copies of the source or earlier variations, and
// pairs of variations that stay too close to one another.
func validateMorePrompts(source string, earlier, raw []string, count int) string {
	clean := make([]string, 0, len(raw))
	for _, p := range raw {
		if p = strings.TrimSpace(p); p != "" {
			clean = append(clean, p)
			if count > 0 && len(clean) == count {
				break
			}
		}
	}
	if len(clean) == 0 {
		return `Your reply held no "prompts".`
	}
	src := strings.TrimSpace(source)
	for _, p := range clean {
		if strings.EqualFold(p, src) || prompts.Overlap(p, src, "") >= 0.72 {
			return "One of your prompts stays too close to the source prompt; reimagine the setting, pose, framing and lighting more boldly."
		}
		for _, old := range earlier {
			if strings.EqualFold(p, strings.TrimSpace(old)) || prompts.Overlap(p, old, "") >= 0.75 {
				return "One of your prompts repeats an earlier variation; write a fresh direction instead."
			}
		}
	}
	for i := range clean {
		for j := i + 1; j < len(clean); j++ {
			if strings.EqualFold(clean[i], clean[j]) || prompts.Overlap(clean[i], clean[j], "") >= 0.55 {
				return "Two of your variations are too alike; give each a genuinely different setting, pose, framing and lighting."
			}
		}
	}
	return ""
}
