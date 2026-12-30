// Package profile is a person's taste as they and an administrator see it, in Studio and through the tools:
// reading it whole, editing it, and forgetting what was learnt.
package profile

import (
	"context"
	"database/sql"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/tidy"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// Service reads and edits what Taste holds of an account.
type Service struct {
	plugin.Services
	preferences *preferences.Service
	learnt      *learnt.Service
}

func New(deps plugin.Services, preferences *preferences.Service, learnt *learnt.Service) *Service {
	return &Service{Services: deps, preferences: preferences, learnt: learnt}
}

type profile struct {
	Preferences preferences.Preferences `json:"preferences"`
	Learnt      learnt.Learnt           `json:"learnt"`
	Notes       []taste.Note            `json:"notes"`
	// Asks are what they keep asking for or asking to leave out.
	Asks []preferences.Ask `json:"asks"`
	// Suggestions are the tidy-ups of these lists waiting for the person.
	Suggestions []tidy.Suggestion `json:"suggestions"`
	// Resolutions are the ranges Likes and Dislikes offer: the gallery's Size bands, by its names.
	Resolutions []resolution `json:"resolutions"`
}

type resolution struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *Service) enabledAreas() []string {
	var out []string
	if s.Enabled("chat") {
		out = append(out, "chats")
	}
	if s.Enabled("dream") {
		out = append(out, "dream")
	}
	return append(out, "suggestions", "writing")
}

func (s *Service) profile(ctx context.Context, account int64) (profile, error) {
	var out profile
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if out.Preferences, err = preferences.Read(ctx, tx, account); err != nil {
			return err
		}
		if out.Notes, err = preferences.Notes(ctx, tx, account, preferences.MaxNotes); err != nil {
			return err
		}
		if _, out.Asks, err = preferences.Effective(ctx, tx, account); err != nil {
			return err
		}
		out.Suggestions, err = tidy.ReadSuggestions(ctx, tx, account, "status='pending'")
		return err
	})
	if err != nil {
		return profile{}, err
	}
	allowed := s.enabledAreas()
	out.Preferences.Areas = slices.DeleteFunc(slices.Clone(out.Preferences.Areas), func(a string) bool { return !slices.Contains(allowed, a) })
	for _, band := range listing.GallerySizes {
		out.Resolutions = append(out.Resolutions, resolution{band.ID, band.Label})
	}
	out.Asks = slices.DeleteFunc(out.Asks, func(a preferences.Ask) bool { return !phrases.Visual(a.Phrase) })
	out.Learnt, err = s.learnt.Explanation(ctx, account)
	return out, err
}

func (s *Service) ReadProfile(ctx context.Context, a accounts.Account, _ plugin.None) (profile, error) {
	return s.profile(ctx, a.ID)
}

func (s *Service) EditProfile(ctx context.Context, a accounts.Account, in preferences.PreferenceEdit) (profile, error) {
	return s.editProfileOf(ctx, a.ID, in)
}

func (s *Service) editProfileOf(ctx context.Context, account int64, edit preferences.PreferenceEdit) (profile, error) {
	valid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		valid, err = preferences.Edit(ctx, tx, account, edit)
		return err
	})
	if err == nil && !valid {
		return profile{}, plugin.ToolError{Message: "Keep likes and dislikes under 4,000 characters and 100 entries each, words and tags under 80 characters, and areas known"}
	}
	if err != nil {
		return profile{}, err
	}
	plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "preferences"})
	return s.profile(ctx, account)
}
