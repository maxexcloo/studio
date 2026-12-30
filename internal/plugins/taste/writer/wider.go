package writer

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// WiderLeast narrow entries make one wider one.
const WiderLeast = 3

// A Narrow is one of the person's entries, and the key that tells it from the others.
type Narrow struct{ Key, Text string }

// Wider asks the text model for one wider phrase in place of several narrow entries on a side, likes or
// dislikes, that share an idea. It gives those the phrase replaces, by their place in narrow, and "" for
// none.
func (s *Service) Wider(ctx context.Context, a accounts.Account, side string, narrow []Narrow) (phrase string, replaces []int, err error) {
	var list strings.Builder
	for i, e := range narrow {
		fmt.Fprintf(&list, "%d. %s\n", i+1, e.Text)
	}
	what := map[string]string{"likes": "likes", "dislikes": "dislikes"}[side]
	instruction := prompts.Lines("These are entries a person "+what+" in pictures, numbered. Only if at least three of them are narrow cases of one clear idea (such as \"red wool coat\", \"long green coat\" and \"trench coat\", which are all \"long coats\"), name that idea in a short, wider phrase of at most four words that covers them all; otherwise reply {\"skip\":true}.",
		prompts.JSON(`{"phrase": "<the wider phrase>", "replaces": [<numbers>]}`),
		"Write the phrase in American English.", prompts.Data("the entries")) + "\n" + list.String()
	reply, err := ask(ctx, s, a, "taste-tidy", instruction, func(r *struct {
		Skip     bool
		Phrase   string
		Replaces []int
	}) string {
		if r.Skip {
			return ""
		}
		if strings.TrimSpace(r.Phrase) == "" || len([]rune(r.Phrase)) > phrases.MaxPhrase {
			return `Your reply had no usable "phrase".`
		}
		distinct := 0
		seen := map[string]bool{}
		for _, n := range r.Replaces {
			if n >= 1 && n <= len(narrow) && !seen[narrow[n-1].Key] {
				seen[narrow[n-1].Key] = true
				distinct++
			}
		}
		if distinct < WiderLeast {
			return `Name at least three distinct entry numbers in "replaces", or reply {"skip":true}.`
		}
		return ""
	})
	if errors.Is(err, radiance.ErrUnusable) || err == nil && reply.Skip {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	for _, n := range reply.Replaces {
		if n >= 1 && n <= len(narrow) && !slices.ContainsFunc(replaces, func(i int) bool { return narrow[i].Key == narrow[n-1].Key }) {
			replaces = append(replaces, n-1)
		}
	}
	return strings.Join(strings.Fields(reply.Phrase), " "), replaces, nil
}
