package learnt

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
)

// steeredLimits are how many of each a writer's steering draws from: more words than show, so it
// isn't told the same few each time.
var steeredLimits = func() map[string]int {
	limits := maps.Clone(traitLimits)
	limits["words"] *= 3
	return limits
}()

// Broken is the first word or tag the account never wants that text names, and the first it always
// wants that text lacks, each "" when none.
func (s *Service) Broken(ctx context.Context, account int64, text string) (never, missing []string, err error) {
	var p preferences.Preferences
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, _, err = preferences.Effective(ctx, tx, account)
		return err
	})
	for _, phrase := range p.Dislikes.Phrases() {
		if taste.Names(text, phrase) {
			never = append(never, phrase)
		}
	}
	for _, phrase := range p.Likes.Phrases() {
		if !taste.Mentions(text, phrase) {
			missing = append(missing, phrase)
		}
	}
	return never, missing, err
}

var errArea = errors.New("Unknown taste area")

// Steering reads an account's steering for one area (chats, dream, suggestions or writing).
func (s *Service) Steering(ctx context.Context, account int64, area string) (taste.Steering, error) {
	if area != "" && !slices.Contains(preferences.AreaNames, area) {
		return taste.Steering{}, errArea
	}
	var p preferences.Preferences
	var asks []preferences.Ask
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, asks, err = preferences.Effective(ctx, tx, account)
		return err
	}); err != nil {
		return taste.Steering{}, err
	}
	always, likes := p.Likes.Split()
	never, rest := p.Dislikes.Split()
	out := taste.Steering{On: area != "" && slices.Contains(p.Areas, area), Always: always, Never: never}
	if !out.On {
		return out, nil
	}
	out.Likes, out.Dislikes = likes, rest
	// Asking for variety explores further, but only what a picture can show is written into prompts.
	out.Explore = slices.ContainsFunc(slices.Concat([]string{p.Likes.Text}, p.Likes.IDs("words"), preferences.PhrasesOf(asks, preferences.Want)), func(text string) bool {
		return slices.ContainsFunc(phrases.Variety, func(word string) bool { return taste.Mentions(text, word) })
	})
	asks = slices.DeleteFunc(asks, func(a preferences.Ask) bool { return !phrases.Visual(a.Phrase) })
	samples, _, err := s.samples(ctx, account)
	if err != nil {
		return out, err
	}
	liked, disliked, _, err := s.learned(ctx, account, samples, p, steeredLimits)
	if err != nil {
		return out, err
	}
	learnt, unliked := map[string][]string{}, map[string][]string{}
	out.Shapes = map[string]float64{}
	for _, t := range liked {
		if t.Kind == "shapes" {
			out.Shapes[t.Name] = t.Score
		}
		if owned(p, t) {
			continue
		}
		if t.Kind == "themes" {
			out.Themes = append(out.Themes, taste.Theme{Name: t.Name, Example: t.example})
		} else {
			learnt[t.Kind] = append(learnt[t.Kind], t.Name)
		}
	}
	for _, t := range disliked {
		switch {
		case owned(p, t):
		case t.Kind == "themes", t.Kind == "words":
			out.Away = append(out.Away, taste.Theme{Name: t.Name, Example: t.example})
		case poor(samples, t):
			unliked[t.Kind] = append(unliked[t.Kind], t.Name)
		}
	}
	out.Asks, out.LearntWords = preferences.PhrasesOf(asks, preferences.Want), learnt["words"]
	out.Learnt = taste.Learnt(learnt, unliked)
	return out, nil
}

// poor reports whether the person's own verdicts show plainly that they don't like a model or LoRA (taste.Poor).
// What they only made says nothing.
func poor(samples []sample, t trait) bool {
	liked, judged := 0, 0
	for _, item := range samples {
		if item.made || item.weight == 0 || t.Kind != "models" && t.Kind != "loras" || !slices.Contains(item.values(taste.Facts{})[t.Kind], t.Name) {
			continue
		}
		judged++
		if item.weight > 0 {
			liked++
		}
	}
	return taste.Poor(liked, judged)
}
