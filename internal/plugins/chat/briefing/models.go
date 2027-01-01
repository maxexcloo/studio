package briefing

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/generation"
	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// startModel is the model the account's new work of a kind starts on where a call names none (generation.Service.Unnamed), or "" where
// none can be picked.
func (s *Service) startModel(ctx context.Context, a accounts.Account, kind string) (string, error) {
	if s.Radiance == nil {
		return "", nil
	}
	model, _, err := generation.Service{Services: s.Services}.Unnamed(ctx, a, kind, "")
	if err != nil {
		// A Studio with no model of the kind has none to name.
		if _, none := errors.AsType[generation.Unavailable](err); !none {
			slog.Warn("Chat could not pick the default model", "kind", kind, "error", err)
		}
		return "", nil
	}
	return model, nil
}

// GenerationModels names the models the account's images and videos start on for the system prompt,
// with their prompting guides, the video one's only where video says the chat is about video, and
// returns the guides it gives. Where Radiance can't say which family a model is of, a guide filed under its name
// alone serves, and Chat is told of one it isn't given. A prompt for a model whose
// guide it doesn't give is adapted as it runs (generation.WithGuides). A ctx that doesn't follow guides
// (Guided) has none to give.
func (s *Service) GenerationModels(ctx context.Context, account int64, video bool) (told string, given [][]string, err error) {
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return "", nil, err
	}
	var starts []conversing.Start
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
		starts = append(starts, conversing.Start{Label: picked.label, ID: picked.id, Name: modelnames.Of(ctx, s.Store.Models, picked.id), Filming: picked.kind == "video"})
		if models == nil {
			if models, err = s.Radiance.Catalogue(ctx, s.Store.Models, a); err != nil {
				slog.Warn("Chat could not look up the prompting guides", "error", err)
				models = nil
			}
		}
		guides, err := s.Guides(ctx, a, models, picked.id)
		if err != nil {
			return "", nil, err
		}
		start := &starts[len(starts)-1]
		start.Guides, start.Adapts = guides, picked.kind == "video" && !video
		start.Unknown = models == nil && len(guides) == 0 && libraryguides.Followed(ctx) && s.Queue.ProviderOf(picked.kind, picked.id) != provenance.ProviderCloud
		if len(guides) > 0 && !start.Adapts {
			given = append(given, guides)
		}
	}
	return conversing.Starts(starts), given, nil
}
