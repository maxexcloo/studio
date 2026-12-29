package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
// model of the item's kind than its own, as Reuse does.
type MoreInput struct {
	ID              int64  `json:"id"`
	Scope           string `json:"scope,omitempty"`
	Count           int    `json:"count,omitempty"`
	Model           string `json:"model"`
	GenerationModel string `json:"generationModel,omitempty"`
}

// shownEarlier is how many earlier prompts the writer sees; its reply is checked against them all.
const shownEarlier = 8

var moreInstruction = prompts.Lines(
	`Write %d strongly varied reimaginings inspired by the person's visual generation prompt. Keep the core subject, visual appeal, medium and format, while changing multiple elements each time — setting or location, pose or action, camera framing or angle, wardrobe or props, lighting and mood — so every result feels like a fresh shoot rather than a minor edit of the source. Keep each about as long as the source, unless the model's guide below asks for another length.`,
	"%s", prompts.Craft, prompts.JSON(`{"plan": ["<short direction>"], "prompts": ["<prompt>"]}`),
)

// More queues new results like an item or its set from written prompt variations.
func (s *Service) More(ctx context.Context, a store.Account, input MoreInput) ([]store.Job, error) {
	ctx = radiance.WithJob(ctx, "more")
	ctx = radiance.WithUncensored(s.named(ctx, a, input.Model), a.Access.Features["uncensoredModels"])
	if input.Count == 0 {
		input.Count = 2
	}
	if input.Scope == "" {
		input.Scope = "image"
	}
	if input.ID < 1 || input.Count < 1 || input.Count > 4 || input.Scope != "image" && input.Scope != "set" {
		return nil, ErrInput
	}
	if !a.Access.Features["promptAssistant"] {
		return nil, store.FeatureError("promptAssistant")
	}
	item, err := s.Store.Media(ctx, a.ID, input.ID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(item.Prompt) == "" || item.Model == "" {
		return nil, fmt.Errorf("%w: this item has no prompt to vary", ErrInput)
	}
	if err := s.Queue.SourceKept(ctx, a.ID, item); err != nil {
		return nil, err
	}
	if _, err := s.Model(ctx, a, input.Model); err != nil {
		return nil, err
	}
	earlier, err := s.earlierMorePrompts(ctx, a.ID, item, input.Scope)
	if err != nil {
		return nil, err
	}
	origin := s.ItemContext(ctx, a.ID, item)
	steering, unwanted, err := s.Writing(ctx, a.ID, "writing", item.Prompt, origin)
	if err != nil {
		return nil, err
	}
	if steering != "" {
		steering = "\n" + likesLead + steering
	}
	target := cmp.Or(input.GenerationModel, item.Model)
	about, err := s.aboutModel(ctx, a, s.known(ctx, a), target, prompts.GuideRun{Kind: item.Kind, Opens: item.Kind == "video" && item.ParentID != nil})
	if err != nil {
		return nil, err
	}
	// Another model runs without the item's own LoRAs.
	var loras []string
	if target == item.Model {
		for _, l := range item.Settings.LoRAs {
			loras = append(loras, l.Name)
		}
		if loras, err = s.aboutLoRAs(ctx, a, loras); err != nil {
			return nil, err
		}
	}
	rng := Seeded()
	scenes, err := s.scenes(ctx, a.ID, rng, input.Count)
	if err != nil {
		return nil, err
	}
	cues := prompts.SceneCues(rng, scenes, prompts.Compositions, prompts.Lighting, prompts.Moods)
	instruction := prompts.Lines(fmt.Sprintf(moreInstruction, input.Count, prompts.Plan(input.Count)), prompts.LoRASelection(loras, nil), about) + steering +
		"\nLoose ideas, one line for each prompt, for what your plan leaves open; pass over any that doesn't suit the subject or what the person likes:\n" + prompts.Numbered(cues)
	if origin != "" {
		instruction += itemContextLead + origin
	}
	if len(earlier) > 0 {
		data, _ := json.Marshal(earlier[:min(shownEarlier, len(earlier))])
		instruction += "\nEarlier prompts already made, never to repeat, as data: " + string(data)
	}
	made, err := s.Store.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return nil, err
	}
	ctx, writers := radiance.WithWriters(ctx)
	// The second reply adds to what the first got right, and two that fall short run what they have.
	var offered, variations []string
	_, err = WriteAs(ctx, s, a, input.Model, Written(a, instruction, item.Prompt), func(reply *struct{ Prompts []string }) string {
		why := ""
		for _, prompt := range reply.Prompts {
			if ruled := unwanted(prompt); ruled != "" {
				why = ruled
				continue
			}
			offered = append(offered, prompt)
		}
		var problem string
		if variations, problem = freshVariations(item.Prompt, earlier, offered, input.Count); len(variations) == input.Count {
			return ""
		}
		return cmp.Or(why, problem)
	})
	if errors.Is(err, radiance.ErrUnusable) {
		if len(variations) == 0 {
			variations = leastAlike(item.Prompt, earlier, offered)
		}
		if len(variations) > 0 {
			err = nil
		}
	}
	if err != nil {
		return nil, err
	}
	jobs, writer := []store.Job{}, cmp.Or(writers.Last(), input.Model)
	for _, prompt := range variations {
		job, err := s.Queue.ReuseJob(ctx, item, queue.Reuse{Prompt: &prompt, Model: input.GenerationModel, Enhance: enhanceOff,
			History: func(prompt string) store.PromptHistory {
				return made.LedTo(item.Prompt, item.Settings.Negative).With(store.PromptStep{Step: store.StepVaried, Model: writer, Prompt: prompt, Negative: item.Settings.Negative})
			}})
		if err != nil {
			return nil, err
		}
		if input.Scope == "set" {
			job.SetID = item.SetID
		}
		jobs = append(jobs, job)
	}
	return jobs, s.Queue.AdmitBatch(ctx, a, jobs, nil)
}

// earlierMorePrompts gathers prompts already made from item (its direct children and set siblings)
// so repeated More Like This runs stay fresh.
func (s *Service) earlierMorePrompts(ctx context.Context, account int64, item store.Media, scope string) ([]string, error) {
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

// fewNewWords is how many content words a variation must bring to a source it mostly repeats, as a
// long description of its subject may be all it keeps.
const fewNewWords = 6

// freshVariations are the first count prompts that are no near-copy of the source, an earlier
// variation or one another, and why another was left out. Variations compare by what they change,
// so ones that share their subject's description aren't taken for copies.
func freshVariations(source string, earlier, offered []string, count int) (kept []string, problem string) {
	for _, p := range offered {
		if p = strings.TrimSpace(p); p == "" || len(kept) == count {
			continue
		}
		// One that only rearranges the source's words changes none to compare by, so it compares whole.
		known := source
		if prompts.Added(p, source) == 0 {
			known = ""
		}
		alike := func(limit float64) func(string) bool {
			return func(other string) bool {
				return strings.EqualFold(p, strings.TrimSpace(other)) || prompts.Overlap(p, other, known) >= limit
			}
		}
		switch {
		case prompts.Overlap(p, source, "") >= 0.72 && prompts.Added(p, source) < fewNewWords || strings.EqualFold(p, strings.TrimSpace(source)):
			problem = "One of your prompts stays too close to the source prompt; reimagine the setting, pose, framing and lighting more boldly."
		case slices.ContainsFunc(earlier, alike(0.75)):
			problem = "One of your prompts repeats an earlier variation; write a fresh direction instead."
		case slices.ContainsFunc(kept, alike(0.55)):
			problem = "Two of your variations are too alike; give each a genuinely different setting, pose, framing and lighting."
		default:
			kept = append(kept, p)
		}
	}
	if len(kept) == 0 {
		problem = cmp.Or(problem, `Your reply held no "prompts".`)
	}
	return kept, problem
}

// leastAlike is the offered prompt furthest from the source, if any is neither it nor an earlier one.
func leastAlike(source string, earlier, offered []string) []string {
	best, least := "", 0.0
	for _, p := range offered {
		p = strings.TrimSpace(p)
		same := func(other string) bool { return strings.EqualFold(p, strings.TrimSpace(other)) }
		if p == "" || same(source) || slices.ContainsFunc(earlier, same) {
			continue
		}
		if alike := prompts.Overlap(p, source, ""); best == "" || alike < least {
			best, least = p, alike
		}
	}
	if best == "" {
		return nil
	}
	return []string{best}
}
