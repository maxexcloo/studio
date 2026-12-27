package dream

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// browsedLeast things saved in Civitai and Reddit let Dream suggest a project from them; it reads
// the latest browsedRead, newest first, so recent saves outweigh old ones.
const (
	browsedLeast = 6
	browsedRead  = 40
)

var siteNames = map[string]string{"civitai": "Civitai", "reddit": "Reddit"}

// fromBrowsing suggests at most one new project from what the account saved while browsing Civitai
// and Reddit, from the sites its Dream settings learn from. Only the phrases Taste learnt from those
// saves reach the text model.
func (s *service) fromBrowsing(ctx context.Context, a store.Account, names, taken []string) ([]proposal, error) {
	if !s.Enabled("taste") || s.Taste.Browsed == nil {
		return nil, nil
	}
	var browsed []taste.Browsed
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		var learn []string
		if state.Settings.LearnCivitai && s.Enabled("civitai") {
			learn = append(learn, "civitai")
		}
		if state.Settings.LearnReddit && s.Enabled("reddit") {
			learn = append(learn, "reddit")
		}
		if len(learn) == 0 {
			return nil
		}
		browsed, err = s.Taste.Browsed(ctx, tx, a.ID, learn, browsedRead)
		return err
	})
	others := append(slices.Clone(names), taken...)
	browsed = safety.Keep(&others, browsed, func(b taste.Browsed) []string { return b.Phrases })
	if err != nil || len(browsed) < browsedLeast {
		return nil, err
	}
	var list strings.Builder
	var sites []string
	for i, b := range browsed {
		fmt.Fprintf(&list, "%d. %s\n", i+1, strings.Join(b.Phrases, ", "))
		if name := siteNames[b.Site]; name != "" && !slices.Contains(sites, name) {
			sites = append(sites, name)
		}
	}
	slices.Sort(sites)
	instruction := prompts.Lines("These describe pictures a person saved while browsing other sites, newest first. Only if a clear idea recurs across at least four of them that is distinct from existing projects ("+
		strings.Join(names, ", ")+")"+unlikeClause(taken)+", write one Dream project for new images of it; otherwise reply {\"skip\":true}. "+broadly,
		prompts.JSON(`{`+newProject+`}`), whySpelling, prompts.Data("the descriptions")) + "\n" + list.String()
	reply, err := askDraft(ctx, s, a, instruction, func(reply *struct {
		Skip                                  bool
		Name, Description, Styles, Scope, Why string
		Examples                              []string
	}) string {
		if reply.Skip {
			return ""
		}
		return checkNewProject(reply.Name, reply.Description, reply.Styles, reply.Examples, names)
	})
	if errors.Is(err, radiance.ErrUnusable) || err == nil && reply.Skip {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	draft := projectInput{Name: reply.Name, Brief: brief{Description: reply.Description, Styles: reply.Styles}, Enabled: true}
	pictures := examples(reply.Examples)
	if pictures == nil || !draft.valid() || slices.Contains(names, strings.ToLower(draft.Name)) {
		return nil, nil
	}
	return []proposal{{by: "dream", Kind: "project", key: "browse:" + strings.ToLower(draft.Name), Title: draft.Name,
		Why:      truncateWhy(reply.Why, fmt.Sprintf("From %d things you saved in %s", len(browsed), strings.Join(sites, " and "))),
		Draft:    draft,
		Examples: pictures, Scope: radiance.Truncate(strings.TrimSpace(reply.Scope), 200)}}, nil
}
