package assistant

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
)

// SampledTaste is how many liked words and tags a writer sees, drawn afresh each time.
const SampledTaste = plugin.SampledTaste

// TasteLines is the account's steering for an area as lines for the system prompt, with the latest notes on their
// taste where it is on, or nothing while the Taste plugin is off.
func (s *Service) TasteLines(ctx context.Context, account int64, area string) (string, error) {
	steering, _, err := s.Writing(ctx, account, area)
	return steering, err
}

// Writing is taste for a writer of prompts, with the check every prompt Studio writes passes: why it
// must be written again for naming what Taste never includes, or "". Never doesn't cover the words
// in own, which are what the person typed or the prompt being changed.
func (s *Service) Writing(ctx context.Context, account int64, area string, own ...string) (steering string, unwanted func(prompt string) string, err error) {
	return s.writingWith(ctx, account, area, true, func(all taste.Steering) taste.Steering { return all.Sampled(Seeded(), SampledTaste) }, own)
}

// changing is writing for a writer that carries out a direct edit, fix or recreation, which sees only
// taste's limits.
func (s *Service) changing(ctx context.Context, account int64, own ...string) (steering string, unwanted func(prompt string) string, err error) {
	return s.writingWith(ctx, account, "writing", false, taste.Steering.Limits, own)
}

// avoiding is Writing for a writer of what to keep out of a picture, which sees nothing Taste always includes.
func (s *Service) avoiding(ctx context.Context, account int64, own ...string) (steering string, unwanted func(prompt string) string, err error) {
	return s.writingWith(ctx, account, "writing", false, func(all taste.Steering) taste.Steering {
		all.Always = taste.Side{}
		return all.Sampled(Seeded(), SampledTaste)
	}, own)
}

// neverBut is what the account's Taste never includes, but for what own names: what the person typed, or the
// prompt being written again.
func (s *Service) neverBut(ctx context.Context, account int64, own ...string) ([]string, error) {
	steering, err := s.Always(ctx, account, "")
	return steering.Allowing(own...).Phrases(), err
}

// neverLoRA reports whether the account's Taste never uses a LoRA, by its name or its role.
func (s *Service) neverLoRA(ctx context.Context, account int64) (func(name string) bool, error) {
	steering, err := s.Always(ctx, account, "")
	if err != nil || len(steering.Never.IDs("loras"))+len(steering.Never.IDs("roles")) == 0 {
		return func(string) bool { return false }, err
	}
	facts, err := s.Taste().Facts(ctx)
	return func(name string) bool { return steering.LoRALean(facts, name) == 0 }, err
}

type setAsideKey struct{}

// settingAside is ctx for writing a prompt whose request goes against some of Taste's Always words, which its
// writers then aren't told of.
func settingAside(ctx context.Context, words []string) context.Context {
	return context.WithValue(ctx, setAsideKey{}, words)
}

// writingWith is writing with what keep leaves of the steering, and their notes where asked for.
func (s *Service) writingWith(ctx context.Context, account int64, area string, notes bool, keep func(taste.Steering) taste.Steering, own []string) (steering string, unwanted func(prompt string) string, err error) {
	var never []string
	aside, _ := ctx.Value(setAsideKey{}).([]string)
	steering, err = s.tasteOf(ctx, account, area, notes, func(all taste.Steering) taste.Steering {
		all = all.Allowing(own...).Without(aside)
		never = all.Phrases()
		return keep(all)
	})
	return steering, func(prompt string) string { return taste.Unwanted(prompt, never) }, err
}

// shownNotes is how many of their latest notes on their taste a writer sees.
const shownNotes = 5

// TasteOf is taste with only what keep leaves of the steering, and their notes.
func (s *Service) TasteOf(ctx context.Context, account int64, area string, keep func(taste.Steering) taste.Steering) (string, error) {
	return s.tasteOf(ctx, account, area, true, keep)
}

func (s *Service) tasteOf(ctx context.Context, account int64, area string, notes bool, keep func(taste.Steering) taste.Steering) (string, error) {
	if !s.On("taste") {
		return "", nil
	}
	steering, err := s.Taste().Steering(ctx, account, area)
	if err != nil {
		return "", err
	}
	lines := keep(steering).Lines()
	if notes && steering.On {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			notes, err := s.Taste().Notes(ctx, tx, account, shownNotes)
			for _, n := range notes {
				lines = append(lines, "Their note: "+n.Text)
			}
			return err
		}); err != nil {
			return "", err
		}
	}
	if len(lines) == 0 {
		return "", nil
	}
	if !steering.On {
		return "\n" + taste.Rules(lines), nil
	}
	return "\n" + taste.Taste(lines), nil
}

// Always is the account's steering for an area, for bringing a prompt Studio wrote to what its Taste
// always includes (Steering.Lacking and Complete), which generation checks word for word. It is empty
// while the Taste plugin is off.
func (s *Service) Always(ctx context.Context, account int64, area string) (taste.Steering, error) {
	if !s.On("taste") {
		return taste.Steering{}, nil
	}
	return s.Taste().Steering(ctx, account, area)
}

// Heard passes the person's own words to Taste. A change to a picture has no source of its own, so
// the same words count once a day.
func (s *Service) Heard(ctx context.Context, account int64, source, text string) {
	if !s.On("taste") || text == "" {
		return
	}
	if source == "" {
		source = "change:" + time.Now().UTC().Format(time.DateOnly) + ":" + text
	}
	changed, err := s.Taste().Heard(ctx, account, source, text)
	if err != nil {
		slog.Warn("Teach Taste from a request", "error", err)
	} else if changed {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "asks"})
	}
}
