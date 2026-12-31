package writer

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

// noting is an idea's detail with why its finished prompt was checked for copies by words, unless it says so already,
// or that the ideas were compared by meaning: how they were compared is what it tells.
func noting(detail, lost string) string {
	if lost == "" || strings.Contains(detail, lost) || strings.Contains(detail, ideas.ByMeaning) {
		return detail
	}
	return strings.TrimPrefix(detail+" · "+lost, " · ")
}

// WriteIdea replaces a new idea's template with one a chat model writes, off the GPU path
// (WriterReply), of the idea Studio chooses first (brief). An unusable reply is
// rewritten once; it fails without a chat model, or with a second one.
func (s *Service) WriteIdea(ctx context.Context, a accounts.Account, c *wire.Card, w Writing) error {
	if s.Assistant == nil || s.Radiance == nil {
		return choosing.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, WriterWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Dream's idea writer could not read Radiance's models", "error", err)
		return err
	}
	guides, err := libraryguides.Texts(ctx, s.Store, a, radiance.Kin(models, w.Model))
	if err != nil {
		slog.Warn("Dream's idea writer could not read the model's prompting guide", "model", w.Model, "error", err)
	}
	w.Known, w.about = s.hydrateLoRAAbout(ctx, a, w.Known, append(learn.Names(w.Offered), w.LoRAs...))
	w.strengths = s.strengths(ctx, a, w.Model)
	named, err := libraryguides.Name(ctx, s.Store, a, radiance.Kin(models, w.Model))
	if err != nil {
		return err
	}
	guide := prompts.GuideIn(w.Model, guides, w.run())
	b, err := s.ideasBrief(ctx, a, w.Kind, w.Excluded)
	if err != nil {
		return err
	}
	b = w.brief(b, guide)
	if err := s.sounds(ctx, models, &b); err != nil {
		return err
	}
	steps, err := s.choose(ctx, a, models, b, 1)
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's idea writer failed", "error", err)
		}
		return err
	}
	messages := w.Messages(a, guide)
	messages[1].Content += "\n" + w.writes(steps[0].Prompt)
	lost := ""
	retry := "Keep the idea and play it out differently, in its action, setting details and composition; do not paraphrase the rejected prompt."
	written, err := write(ctx, s, a, models, messages, func(written *struct {
		Prompt string
		Title  string
		Aspect string
		LoRAs  []string
		// Characters are the names of the saved characters it shows.
		Characters []string
	}) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		if wrong := w.Problem(written.Prompt); wrong != "" {
			return wrong + " " + retry
		}
		if written.Prompt == "" {
			return ""
		}
		var copies []int
		if copies, lost = s.compiler(a, models).Copies(ctx, b, []string{written.Prompt}); len(copies) > 0 {
			return "You repeated a recent idea. " + retry
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, choosing.ErrNoModel) {
			slog.Warn("Dream's idea writer failed", "error", err)
		}
		return err
	}
	c.Prompt = core.TrimPrompt(written.Prompt)
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	for _, l := range w.Liked {
		in.Likes = append(in.Likes, l.Prompt)
	}
	steps[0].Detail = noting(steps[0].Detail, lost)
	in.Ideas, in.Guides = steps, []string{named}
	for _, x := range w.Characters {
		if slices.ContainsFunc(written.Characters, func(name string) bool { return strings.EqualFold(strings.TrimSpace(name), x.Name) }) {
			in.Characters = append(in.Characters, x.ID)
		}
	}
	in.Title = wording.Line(written.Title, 80)
	if !w.OnCloud && !w.Sized && w.Shape.Width > 0 && w.Shape.Height > 0 {
		if ratio, ok := core.ParseAspect(written.Aspect); ok {
			if w.Lean.Lean("shapes", taste.Orientation(ratio, 1)) > 0 {
				if in.Params == nil {
					in.Params = map[string]any{}
				}
				// A size aspect set keeps its resolution tier.
				size, _ := in.Params["size"].(string)
				if width, height := radiance.Size(size); w.Kind == "video" && size == "" {
					in.Params["target"] = map[string]string{"aspect_ratio": requests.AspectRatio(ratio)}
				} else if size := w.Card.Fit(ratio, cmp.Or(width*height, w.Shape.Width*w.Shape.Height)); size != "" {
					in.Params["size"] = size
					delete(in.Params, "target")
				}
			}
		}
	}
	if stack := chosen(w.Offered, w.Known, written.LoRAs, written.Prompt); len(stack) > 0 {
		if in.Params == nil {
			in.Params = map[string]any{}
		}
		in.Params["loras"] = stack
	}
	c.Inputs, _ = json.Marshal(in)
	return nil
}

// ContextOf is what an item's writers are told of where it came from (ItemContext), "" for 0 or an
// item that is gone.
func (s *Service) ContextOf(ctx context.Context, account, id int64) string {
	if id == 0 {
		return ""
	}
	item, err := s.Store.Items.Media(ctx, account, id)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			slog.Warn("Dream's writer could not read where an item came from", "media", id, "error", err)
		}
		return ""
	}
	return s.ItemContext(ctx, account, item)
}

// strengths are what the Library says a model does best (modelrecords.Strengths).
func (s *Service) strengths(ctx context.Context, a accounts.Account, model string) string {
	notes, err := modelrecords.Strengths(ctx, s.Store, a, model)
	if err != nil {
		slog.Warn("Dream's writer could not read what the model does best", "model", model, "error", err)
	}
	return notes
}
