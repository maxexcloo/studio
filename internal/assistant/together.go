package assistant

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// batchJob is the text job that rewrites several prompts, whose reply grows with them.
const batchJob = "enhance-batch"

// EnhanceTogether rewrites several prompts of one request in one reply, as rewrite does one: input's level and
// add-ons, for its model. asked is what the person said of them, and aside the words Taste always includes that it goes against. It returns them in order, and the guide they
// followed for Prompt History.
func (s *Service) EnhanceTogether(ctx context.Context, a accounts.Account, input Input, together []string, asked string, aside []string) ([]rewriting.Written, string, error) {
	input.Action, input.Prompt, input.together, input.asked, input.setAside = "rewrite", strings.Join(together, "\n"), together, asked, aside
	draft, err := s.Assist(asking.WithPrompts(ctx, len(together)), a, input)
	return draft.together, draft.Guide, err
}

// Unenhanced is why prompts could not be rewritten, as a job that could not be enhanced says it.
func Unenhanced(err error) string { return unenhanced(err).Error() }

// negativesOnly is negativeOnly for several prompts, whose negatives one reply writes.
func (s *Service) negativesOnly(ctx context.Context, a accounts.Account, input Input, write bool) (Draft, error) {
	var out Draft
	for _, prompt := range input.together {
		out.together = append(out.together, rewriting.Written{Prompt: prompt})
	}
	if !write || input.GenerationModel == "" {
		return out, nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return Draft{}, err
	}
	c, err := s.Generation(ctx, models, input.GenerationModel)
	if err != nil || !c.Negative {
		return out, err
	}
	request := input.request()
	if request.Steering, _, err = s.avoiding(ctx, a.ID, input.Prompt); err != nil {
		return Draft{}, err
	}
	if out.together, err = s.rewriter(a, input.Model).Negatives(ctx, request); err != nil {
		return Draft{}, err
	}
	return out, nil
}
