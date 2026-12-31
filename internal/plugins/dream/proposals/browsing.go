package proposals

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

// browsedLeast things saved in Civitai and Reddit let Dream suggest a project from them; it reads
// the latest browsedRead, newest first, so recent saves outweigh old ones.
const (
	browsedLeast = 6
	browsedRead  = 40
)

// fromBrowsing suggests at most one new project from what the account saved while browsing Civitai
// and Reddit, from the sites its Dream settings learn from. Only the phrases Taste learnt from those
// saves reach the text model.
func (s *Service) fromBrowsing(ctx context.Context, a accounts.Account, names, taken []string) ([]wire.Proposal, error) {
	var browsed []taste.Browsed
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		learn := s.SavedSites(state.Settings)
		if len(learn) == 0 {
			return nil
		}
		browsed, err = s.Taste().Browsed(ctx, tx, a.ID, learn, browsedRead)
		return err
	})
	if err != nil || len(browsed) < browsedLeast {
		return nil, err
	}
	var list []string
	var sites []string
	for _, b := range browsed {
		list = append(list, strings.Join(b.Phrases, ", "))
		if name := projects.SiteName[b.Site]; name != "" && !slices.Contains(sites, name) {
			sites = append(sites, name)
		}
	}
	slices.Sort(sites)
	by, err := s.briefs(ctx, a)
	if err != nil {
		return nil, err
	}
	reply, err := by.FromBrowsing(ctx, list, names, taken)
	if errors.Is(err, asking.ErrUnusable) || err == nil && reply.Skip {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	draft := wire.ProjectInput{Name: reply.Name, Brief: wire.Brief{Description: reply.Description, Styles: reply.Styles}, Enabled: true}
	pictures := suggesting.Examples(reply.Examples)
	if pictures == nil || !draft.Valid() || slices.Contains(names, strings.ToLower(draft.Name)) {
		return nil, nil
	}
	return []wire.Proposal{{By: "dream", Kind: "project", Key: "browse:" + strings.ToLower(draft.Name), Title: draft.Name,
		Why:      truncateWhy(reply.Why, fmt.Sprintf("From %d things you saved in %s", len(browsed), strings.Join(sites, " and "))),
		Draft:    draft,
		Examples: pictures, Scope: wording.Truncate(strings.TrimSpace(reply.Scope), 200)}}, nil
}
