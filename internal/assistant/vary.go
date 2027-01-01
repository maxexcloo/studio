package assistant

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/rewriting"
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

// vary writes distinct prompts from one, each from an idea of its own (rewriting.Vary). images are the picture
// they change, for a writer that sees it.
func (s *Service) vary(ctx context.Context, a accounts.Account, input Input, models []radiance.Model, capabilities capability.Set, images []string) (Draft, error) {
	change := strings.TrimSpace(input.Change)
	brief, err := s.IdeasBrief(ctx, a, "writing", capabilities.Kind, input.Prompt, change, input.Context)
	if err != nil {
		return Draft{}, err
	}
	brief.Images = images
	rewriting.Vary(&brief, input.Prompt, change, input.Context, input.Mode == rewriting.ActionEdit)
	guide, err := s.ideasFor(ctx, a, &brief, models, input.GenerationModel, input.LoRAs, s.changeRun(ctx, a, input, capabilities.Kind))
	if err != nil {
		return Draft{}, err
	}
	made, _, err := s.IdeasBy(ctx, a, input.Model).Compile(ctx, brief, rewriting.VariationCount(input.Variants), guide)
	var draft Draft
	for _, idea := range made {
		draft.Variations = append(draft.Variations, idea.Prompt)
		draft.VariationSteps = append(draft.VariationSteps, idea.Steps)
		draft.by = idea.Steps[len(idea.Steps)-1].Model
	}
	return draft, err
}
