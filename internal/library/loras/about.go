package loras

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// About is what the Library says of each LoRA a prompt runs with, for the writer that builds on them: what it is
// for, its trigger words and how to prompt it.
func About(ctx context.Context, db *store.Store, a accounts.Account, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	known, err := Load(ctx, db)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, name := range names[:min(8, len(names))] {
		l := known.Of(name)
		about := []string{string(l.Role)}
		if !guides.Followed(ctx) {
			l.Guidance = ""
		}
		for _, text := range []string{l.Description, l.Guidance} {
			if text != "" {
				about = append(about, prompts.MenuText(text, 600))
			}
		}
		if triggers := l.Triggers(); len(triggers) > 0 {
			about = append(about, "trigger words: "+strings.Join(triggers[:min(8, len(triggers))], ", "))
		}
		texts, err := guides.Texts(ctx, db, a, []string{name})
		if err != nil {
			return nil, err
		}
		out = append(out, prompts.MenuText(name, 80)+" ("+strings.Join(append(about, texts...), "; ")+")")
	}
	return out, nil
}
