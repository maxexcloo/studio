package briefing

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/conversing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// madeWindow bounds how many of a chat's newest jobs its work note reads.
const madeWindow = 500

// shownRunes is how much of a prompt says what its result shows.
const shownRunes = 120

// work says where the work this chat queued stands now, by group in the order it was asked for
// (conversing.Stands). With it comes what each job made, oldest first. A chat that queued nothing has
// neither.
func (s *Service) work(ctx context.Context, account int64, c wire.Conversation) (string, []conversing.Made, error) {
	listed, err := s.Store.Jobs.JobsFrom(ctx, account, provenance.Origin{Kind: "chat", Ref: c.ID}, madeWindow)
	if err != nil || len(listed) == 0 {
		return "", nil, err
	}
	// A job run again stands in for the run before it.
	newest := map[int64]jobs.Job{}
	for _, j := range listed {
		lineage := j.ID
		if j.RetryOf != 0 {
			lineage = j.RetryOf
		}
		if j.ID > newest[lineage].ID {
			newest[lineage] = j
		}
	}
	type group struct {
		conversing.Run
		first int64
	}
	groups := map[string]*group{}
	var made []conversing.Made
	for _, id := range slices.Sorted(maps.Keys(newest)) {
		j := newest[id]
		title := j.SetTitle
		// Each model a named run was asked of is a group of its own, as in Activity.
		key := fmt.Sprint(title, "/", j.GroupID)
		if title == "" {
			title = untitled(j)
			key = title
		}
		g := groups[key]
		if g == nil {
			g = &group{Run: conversing.Run{Title: title, Model: modelnames.FromID(j.Model)}, first: j.ID}
			groups[key] = g
		}
		switch j.Status {
		case "done":
			one := conversing.Made{Job: id, Shows: cmp.Or(wording.Line(h3.Descriptive(j.Prompt), shownRunes), title)}
			for _, r := range j.Results {
				one.Items = append(one.Items, fmt.Sprint(r.ID))
			}
			g.Items, made = append(g.Items, one.Items...), append(made, one)
		case "failed":
			g.Failed = append(g.Failed, j.Error)
		case "cancelled":
			g.Gone++
		default:
			g.Waiting++
		}
	}
	ordered := slices.SortedFunc(maps.Values(groups), func(a, b *group) int { return cmp.Compare(a.first, b.first) })
	runs := make([]conversing.Run, len(ordered))
	for i, g := range ordered {
		runs[i] = g.Run
	}
	return conversing.Stands(runs), made, nil
}

// untitled names a job with no group title by what it does.
func untitled(j jobs.Job) string {
	if j.Action != "" {
		return strings.ToUpper(j.Action[:1]) + j.Action[1:]
	}
	return "Untitled"
}
