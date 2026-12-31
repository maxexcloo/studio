package briefing

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// madeWindow bounds how many of a chat's newest jobs its work note reads.
const madeWindow = 200

// work says where the work this chat queued stands now, by group in the order it was asked for,
// so a reply can follow "the second one" or "all of these" and notice what finished or failed
// since it queued it. A chat that queued nothing has none.
func (s *Service) work(ctx context.Context, account int64, c wire.Conversation) (string, error) {
	listed, err := s.Store.Jobs.JobsFrom(ctx, account, provenance.Origin{Kind: "chat", Ref: c.ID}, madeWindow)
	if err != nil || len(listed) == 0 {
		return "", err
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
		title, model  string
		first         int64
		items, failed []string
		waiting, gone int
	}
	groups := map[string]*group{}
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
			g = &group{title: title, model: modelnames.FromID(j.Model), first: j.ID}
			groups[key] = g
		}
		switch j.Status {
		case "done":
			for _, r := range j.Results {
				g.items = append(g.items, fmt.Sprint(r.ID))
			}
		case "failed":
			g.failed = append(g.failed, j.Error)
		case "cancelled":
			g.gone++
		default:
			g.waiting++
		}
	}
	ordered := slices.SortedFunc(maps.Values(groups), func(a, b *group) int { return cmp.Compare(a.first, b.first) })
	var b strings.Builder
	b.WriteString("\nWhere the work this chat queued stands now, oldest first, as data. Results are numbered by gallery item ID, in the order shown. When something failed since your last reply, say so in a line and offer the sensible next step.\n")
	for _, g := range ordered {
		b.WriteString("- " + g.title + " (" + g.model + "):")
		if len(g.items) > 0 {
			b.WriteString(" made items " + strings.Join(g.items, ", ") + ";")
		}
		if g.waiting > 0 {
			fmt.Fprintf(&b, " %d still queued or running;", g.waiting)
		}
		if len(g.failed) > 0 {
			slices.Sort(g.failed)
			fmt.Fprintf(&b, " %d failed (%s);", len(g.failed), strings.Join(slices.Compact(g.failed), "; "))
		}
		if g.gone > 0 {
			fmt.Fprintf(&b, " %d cancelled;", g.gone)
		}
		b.WriteString("\n")
	}
	return b.String() + "\n", nil
}

// untitled names a job with no group title by what it does.
func untitled(j jobs.Job) string {
	if j.Action != "" {
		return strings.ToUpper(j.Action[:1]) + j.Action[1:]
	}
	return "Untitled"
}
