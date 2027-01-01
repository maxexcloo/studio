package briefing

import (
	"cmp"
	"context"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/generation"
	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Brief is what every round of a turn tells its model besides the thread.
type Brief struct {
	conversing.Brief
	// TasteOn is whether the person has their taste on for Chats, not only its rules.
	TasteOn bool
	// Outside are the tools of the chat's MCP servers.
	Outside map[string]plugin.Tool
}

// Guided has what is written with ctx follow prompting guides or not, as the chat says, or the account
// where it doesn't.
func (s *Service) Guided(ctx context.Context, account int64, c wire.Conversation) (context.Context, error) {
	prefs, err := s.Store.Settings.Preferences(ctx, account)
	return libraryguides.Following(ctx, prefs.FollowsGuides(c.EnhanceAddOns)), err
}

// enhances reports whether Studio rewrites the chat's prompts, which it doesn't by a style that has gone or
// that the account may not use.
func (s *Service) enhances(ctx context.Context, account int64, c wire.Conversation) (bool, error) {
	addOns := *cmp.Or(c.EnhanceAddOns, new([]string{}))
	if !settings.Rewrites(c.Enhance, addOns) {
		return false, nil
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return false, err
	}
	level, addOns, err := s.Styled(ctx, a, c.Enhance, addOns)
	return settings.Rewrites(level, addOns), err
}

// Compose gathers all that steers a turn's reply: the person's own instructions and memory, the project the
// chat is attached to, the characters it keeps, their taste, their services and where the chat's work stands.
// It returns the ctx the turn's rounds run with.
func (s *Service) Compose(ctx context.Context, account int64, c wire.Conversation, model radiance.Model, thread []conversing.Message, characters []characters.Character) (context.Context, Brief, error) {
	var b Brief
	about := conversing.About{Instructions: c.Instructions, Characters: assistant.Described(characters), Taste: s.Enabled("taste"), Dream: s.Enabled("dream"),
		Video: conversing.AboutVideo(c.Instructions, thread), Variety: c.Variety, Tools: model.Capabilities.Tools}
	var err error
	about.Steering, about.Liked, about.TasteOn, err = s.chatTaste(ctx, account)
	if err != nil {
		return ctx, b, err
	}
	b.TasteOn = about.TasteOn
	if ctx, err = s.Guided(ctx, account, c); err != nil {
		return ctx, b, err
	}
	about.Unguided = !libraryguides.Followed(ctx)
	models, guides, err := s.GenerationModels(ctx, account, about.Video)
	if err != nil {
		return ctx, b, err
	}
	about.Models, ctx = models, generation.WithGuides(ctx, guides...)
	if prefs, err := s.Store.Settings.Preferences(ctx, account); err != nil {
		return ctx, b, err
	} else if prefs.ChatMemory != nil {
		about.Memory = *prefs.ChatMemory
	}
	if about.Project, err = s.Dream().Brief(ctx, account, c.ID); err != nil {
		return ctx, b, err
	}
	if about.Enhanced, err = s.enhances(ctx, account, c); err != nil {
		return ctx, b, err
	}
	b.Outside, about.Away, err = s.outside(ctx, account, c, model)
	if err != nil {
		return ctx, b, err
	}
	about.Services = len(b.Outside) > 0
	about.Work, about.Made, err = s.work(ctx, account, c)
	if err != nil {
		return ctx, b, err
	}
	b.Brief = about.Brief()
	return ctx, b, nil
}
