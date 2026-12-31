package briefing

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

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

// work says where the work this chat queued stands now, by group in the order it was asked for,
// so a reply can follow "the second one" or "all of these" and notice what finished or failed
// since it queued it. With it comes what each job made, oldest first. A chat that queued nothing has
// neither.
func (s *Service) work(ctx context.Context, account int64, c wire.Conversation) (string, []madeByJob, error) {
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
		title, model  string
		first         int64
		items, failed []string
		waiting, gone int
	}
	groups := map[string]*group{}
	var made []madeByJob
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
			one := madeByJob{Job: id, Shows: cmp.Or(wording.Line(h3.Descriptive(j.Prompt), shownRunes), title)}
			for _, r := range j.Results {
				one.Items = append(one.Items, fmt.Sprint(r.ID))
			}
			g.items, made = append(g.items, one.Items...), append(made, one)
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
	return b.String() + "\n", made, nil
}

// untitled names a job with no group title by what it does.
func untitled(j jobs.Job) string {
	if j.Action != "" {
		return strings.ToUpper(j.Action[:1]) + j.Action[1:]
	}
	return "Untitled"
}
