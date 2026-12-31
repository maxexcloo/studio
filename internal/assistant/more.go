package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// MoreInput asks for new results like one item (scope image) or like its whole set (scope set),
// each from an idea of its own (package ideas) for the source prompt. GenerationModel runs them on another
// model of the item's kind than its own, as Reuse does.
type MoreInput struct {
	ID              int64  `json:"id"`
	Scope           string `json:"scope,omitempty"`
	Count           int    `json:"count,omitempty"`
	Model           string `json:"model"`
	GenerationModel string `json:"generationModel,omitempty"`
}

// What More's ideas and prompts are.
const (
	moreGoal  = "Each idea reimagines the prompt to vary as if from a fresh shoot: its core subject, appeal, medium and format stay, and much else changes. "
	moreRules = "Write the idea as a new prompt that keeps the core subject, medium and format of the prompt to vary, and about its length, unless the model's guide asks for another."
)

// More queues new results like an item or its set from written prompt variations.
func (s *Service) More(ctx context.Context, a accounts.Account, input MoreInput) ([]jobs.Job, error) {
	ctx = asking.WithJob(ctx, "more")
	ctx = asking.WithUncensored(s.Texts().Naming(ctx, a, input.Model), a.Access.Features["uncensoredModels"])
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
		return nil, accounts.FeatureError("promptAssistant")
	}
	item, err := s.Store.Items.Media(ctx, a.ID, input.ID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(item.Prompt) == "" || item.Model == "" {
		return nil, fmt.Errorf("%w: this item has no prompt to vary", ErrInput)
	}
	if err := jobrequest.SourceKept(ctx, s.Store, a.ID, item); err != nil {
		return nil, err
	}
	if _, err := s.Texts().Model(ctx, a, input.Model); err != nil {
		return nil, err
	}
	earlier, err := s.earlierMorePrompts(ctx, a.ID, item, input.Scope)
	if err != nil {
		return nil, err
	}
	origin := s.ItemContext(ctx, a.ID, item)
	brief, err := s.IdeasBrief(ctx, a, "writing", item.Kind, item.Prompt, origin)
	if err != nil {
		return nil, err
	}
	brief.Goal, brief.Rules, brief.Source, brief.Context, brief.Check = moreGoal+taste.LikesLead, moreRules, item.Prompt, origin, brief.Unwanted
	brief.Images = s.pictureFor(ctx, a, input.Model, item)
	if item.Kind == "video" && item.ParentID != nil {
		// A clip is seen by the picture it opens on.
		brief.Images = s.pictureOf(ctx, a, input.Model, *item.ParentID)
	}
	brief.Beside = earlier
	brief.Recent = slices.DeleteFunc(brief.Recent, func(prompt string) bool { return prompt == item.Prompt })
	brief.Prefer = func(prompt string) string {
		_, problem := freshVariations(item.Prompt, earlier, []string{prompt}, 1)
		return problem
	}
	model := cmp.Or(input.GenerationModel, item.Model)
	// Another model runs without the item's own LoRAs.
	var loras []string
	if model == item.Model {
		for _, l := range item.Settings.LoRAs {
			loras = append(loras, l.Name)
		}
	}
	run := target.GuideRun{Kind: item.Kind}
	if item.Kind == "video" {
		run = clipRun(item)
	}
	guide, err := s.ideasFor(ctx, a, &brief, s.known(ctx, a), model, loras, run)
	if err != nil {
		return nil, err
	}
	made, err := s.Store.Items.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return nil, err
	}
	variations, _, err := s.IdeasBy(ctx, a, input.Model).Compile(ctx, brief, input.Count, guide)
	if err != nil {
		return nil, err
	}
	jobs := []jobs.Job{}
	for _, idea := range variations {
		job, err := jobrequest.NewReuser(s.Store, s.Queue.ProviderOf).Job(ctx, item, jobrequest.Reuse{Prompt: &idea.Prompt, Model: input.GenerationModel, Enhance: enhanceOff,
			History: func(prompt string) provenance.PromptHistory {
				history := made.LedTo(item.Prompt, item.Settings.Negative)
				for _, step := range idea.Steps {
					if step.Step == provenance.StepVaried {
						step.Prompt, step.Negative = prompt, item.Settings.Negative
					}
					history = history.With(step)
				}
				return history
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
func (s *Service) earlierMorePrompts(ctx context.Context, account int64, item items.Media, scope string) ([]string, error) {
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
		list, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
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
		members, err := s.Store.Listing.Gallery(ctx, account, listing.GalleryFilter{Set: *item.SetID}, nil, limit)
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
		if wording.Added(p, source) == 0 {
			known = ""
		}
		alike := func(limit float64) func(string) bool {
			return func(other string) bool {
				return strings.EqualFold(p, strings.TrimSpace(other)) || wording.Overlap(p, other, known) >= limit
			}
		}
		switch {
		case wording.Overlap(p, source, "") >= wording.Copied && wording.Added(p, source) < fewNewWords || strings.EqualFold(p, strings.TrimSpace(source)):
			problem = "One of your prompts stays too close to the source prompt; reimagine it more boldly."
		case slices.ContainsFunc(earlier, alike(wording.Copied)):
			problem = "One of your prompts repeats an earlier variation; write a fresh direction instead."
		case slices.ContainsFunc(kept, alike(wording.Same)):
			problem = "Two of your variations are too alike; give each an idea of its own."
		default:
			kept = append(kept, p)
		}
	}
	if len(kept) == 0 {
		problem = cmp.Or(problem, `Your reply held no "prompts".`)
	}
	return kept, problem
}
