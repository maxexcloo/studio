package briefing

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
)

// startModel is the model the account's new work of a kind starts on (tools.ResolveModel), or "" where
// none can be picked.
func (s *Service) startModel(ctx context.Context, a accounts.Account, kind string) (string, error) {
	if s.Radiance == nil {
		return "", nil
	}
	model, err := tools.ResolveModel(ctx, s.Services, a, generation.Role(kind), "")
	if err != nil {
		// A Studio with no model of the kind has none to name.
		if _, none := errors.AsType[plugin.ToolError](err); !none {
			slog.Warn("Chat could not pick the default model", "kind", kind, "error", err)
		}
		return "", nil
	}
	return model.Model, nil
}

// GenerationModels names the models the account's images and videos start on for the system prompt,
// with their prompting guides, the video one's only where video says the chat is about video, and
// returns the guides it gives. A guide Radiance can't look up now is left out. A prompt for a model whose
// guide it doesn't give is adapted as it runs (generation.WithGuides). A ctx that doesn't follow guides
// (Guided) has none to give.
func (s *Service) GenerationModels(ctx context.Context, account int64, video bool) (told string, given [][]string, err error) {
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return "", nil, err
	}
	var out strings.Builder
	var models []radiance.Model
	for _, picked := range []struct{ kind, id, label string }{{"image", "", "Images"}, {"video", "", "Videos"}} {
		if picked.id, err = s.startModel(ctx, a, picked.kind); err != nil {
			return "", nil, err
		}
		if picked.id == "" {
			continue
		}
		if s.Queue.ProviderOf(picked.kind, picked.id) == provenance.ProviderCloud &&
			(!a.Access.Features["cloudModels"] || s.Cloud == nil || s.Cloud.Generation == nil) {
			continue
		}
		out.WriteString("\n" + picked.label + " run on " + modelnames.Of(ctx, s.Store.Models, picked.id) + " (model ID " + picked.id + ") unless you name another model.")
		if models == nil {
			if models, err = s.Radiance.Catalogue(ctx, s.Store.Models, a); err != nil {
				slog.Warn("Chat could not look up the prompting guides", "error", err)
				continue
			}
		}
		guides, err := s.Guides(ctx, a, models, picked.id)
		if err != nil {
			return "", nil, err
		}
		switch {
		case len(guides) == 0:
		case picked.kind == "video" && !video:
			out.WriteString(" Studio adapts its prompts to its prompting guide as they run.")
		default:
			out.WriteString("\n" + prompts.Guide(picked.id, guides))
			given = append(given, guides)
		}
	}
	return out.String(), given, nil
}
