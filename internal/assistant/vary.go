package assistant

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/wording"
)

// Seeded is a source of randomness for drawing a writer's choices.
func Seeded() *rand.Rand {
	return rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
}

// recentChanged is how many of an account's latest prompts Surprise Me's change keeps apart from.
const recentChanged = 10

// recentChanges are the prompts of the account's latest pictures, or clips, but the item being
// changed, each cut to its start.
func (s *Service) recentChanges(ctx context.Context, account int64, kind string, item int64, prompt string) (out []string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT prompt FROM media WHERE account_id=? AND kind=? AND id<>? AND prompt<>? AND deleted_at IS NULL AND trim(prompt)<>''
			ORDER BY id DESC LIMIT ?`, account, kind, item, prompt, recentChanged)
		if err != nil {
			return err
		}
		out, err = database.Collect(rows, func(rows *sql.Rows) (string, error) {
			var text string
			err := rows.Scan(&text)
			return wording.Line(text, 220), err
		})
		return err
	})
	slices.Sort(out)
	return slices.Compact(out), err
}

// metaVariation matches a phrase that asks for a variation rather than showing one, such as "random outfit".
var metaVariation = regexp.MustCompile(`\b(?:random|varied|different|another)\s+[a-z]+`)

// copiedMeta is the first phrase of a variation that asks for one and the base prompt didn't have, or nothing.
func copiedMeta(before, after string) string {
	phrases := func(text string) []string {
		return metaVariation.FindAllString(strings.ToLower(strings.Join(strings.Fields(quotation.ReplaceAllString(text, ".")), " ")), -1)
	}
	had := phrases(before)
	for _, phrase := range phrases(after) {
		if !slices.Contains(had, phrase) {
			return phrase
		}
	}
	return ""
}

// maxVariations caps the prompts one request varies into, and defaultVariations is how many an unset count gives.
const (
	maxVariations     = 8
	defaultVariations = 4
)

// variationCount is how many variations a request asks for, in 2 to maxVariations.
func variationCount(n int) int {
	if n < 2 {
		return defaultVariations
	}
	return min(n, maxVariations)
}

// vary writes distinct prompts from one, each from an idea of its own (package ideas): one of what the
// change names or, without one, of whatever suits the prompt. An edit's are each an instruction for the
// picture that prompt made. images are the picture, for a writer that sees it.
func (s *Service) vary(ctx context.Context, a accounts.Account, input Input, models []radiance.Model, capabilities capability.Set, images []string) (Draft, error) {
	change := strings.TrimSpace(input.Change)
	brief, err := s.IdeasBrief(ctx, a, "writing", capabilities.Kind, input.Prompt, change, input.Context)
	if err != nil {
		return Draft{}, err
	}
	brief.Request, brief.Source, brief.Context = change, input.Prompt, input.Context
	brief.Most = maxVariations
	brief.Goal = "Each idea is a variation of the prompt to vary: one distinct, concrete visual choice for what the person names, never the same choice in other words. Everything they don't name stays as it is."
	if change == "" {
		brief.Goal = "Each idea takes the prompt to vary in a direction of its own and says what changes, keeping who or what it shows. " + likesLead
	}
	brief.Rules = "Rewrite the prompt to vary so that it carries the idea out, keeping everything the idea doesn't change."
	brief.Images = images
	run := target.GuideRun{Kind: capabilities.Kind}
	if input.Mode == ActionEdit {
		// Edits say alike what stays, so they don't compare as rewrites of the picture's prompt.
		brief.Source, brief.Context = "", strings.TrimSpace(input.Context+"\nThe prompt that made the picture: "+input.Prompt)
		brief.Goal = "Each idea is one distinct, concrete change to the picture they have, for what the person names, never the same choice in other words. Everything they don't name stays as it is."
		brief.Rules = "The prompt is the instruction for the edit that carries the idea out. " + prompts.Edit
		if capabilities.Kind == "image" {
			run.Kind = "edit"
		}
	}
	brief.Check = ideas.Checks(brief.Unwanted, func(prompt string) string {
		if phrase := cmp.Or(copiedComparative(change, input.Prompt, prompt), copiedMeta(input.Prompt, prompt)); phrase != "" {
			return fmt.Sprintf("Your prompt used the phrase %q; state a concrete, standalone visual choice instead.", phrase)
		}
		return ""
	})
	guide, err := s.ideasFor(ctx, a, &brief, models, input.GenerationModel, input.LoRAs, run)
	if err != nil {
		return Draft{}, err
	}
	made, _, err := s.IdeasBy(ctx, a, input.Model).Compile(ctx, brief, variationCount(input.Variants), guide)
	var draft Draft
	for _, idea := range made {
		draft.Variations = append(draft.Variations, idea.Prompt)
		draft.VariationSteps = append(draft.VariationSteps, idea.Steps)
	}
	return draft, err
}
