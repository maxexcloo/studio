package writer

import (
	"context"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

const (
	// themeShown is how many captions a theme is named from, and MaxThemeName how long its name may be.
	themeShown   = 6
	MaxThemeName = 60
)

// ThemeNames asks the text model for a short name for each group of texts, the most telling first in each,
// that none of taken, in lower case, is already.
func (s *Service) ThemeNames(ctx context.Context, a accounts.Account, groups [][]string, taken map[string]bool) ([]string, error) {
	var list strings.Builder
	for n, texts := range groups {
		fmt.Fprintf(&list, "Group %d:\n", n+1)
		for _, text := range texts[:min(themeShown, len(texts))] {
			fmt.Fprintf(&list, "- %s\n", wording.Line(text, 300))
		}
	}
	instruction := prompts.Lines(
		"Each numbered group below holds descriptions of pictures or clips that are alike. Name what the descriptions of each group share and those of the others don't, in a phrase of two to six plain words that would tell someone what to make more of: what is shown, where, or how it looks. Use no commas, and never name a person, a medium they all have or the group's number.",
		prompts.Content(a.Access.Features["uncensoredModels"]), prompts.AmericanEnglish, prompts.Data("the groups"),
		prompts.JSON(`{"names": ["<the name of group 1>", "<the name of group 2>"]}`)) + "\n" + list.String()
	reply, err := ask(ctx, s, a, "taste-themes", instruction, func(r *struct{ Names []string }) string {
		if len(r.Names) != len(groups) {
			return fmt.Sprintf(`"names" needs exactly %d names, one for each group in order.`, len(groups))
		}
		seen := map[string]bool{}
		for i, name := range r.Names {
			name = strings.Trim(strings.Join(strings.Fields(name), " "), " .\"")
			key := strings.ToLower(name)
			if name == "" || len([]rune(name)) > MaxThemeName || strings.ContainsAny(name, ",;") {
				return fmt.Sprintf("Name %d is empty, too long or has a comma; give a phrase of two to six words.", i+1)
			}
			if taken[key] || seen[key] {
				return fmt.Sprintf("Name %d is another group's already; name what sets this one apart.", i+1)
			}
			r.Names[i], seen[key] = name, true
		}
		return ""
	})
	return reply.Names, err
}
