package conversing

import (
	"fmt"
	"slices"
	"strings"
)

// Run is a group of jobs a chat queued together.
type Run struct {
	Title, Model string
	// Items are the gallery items it made, and Failed why each job that failed did.
	Items, Failed []string
	// Waiting and Gone are how many are still to run and were cancelled.
	Waiting, Gone int
}

// Stands says where the work a chat queued stands now, oldest first, so a reply can follow "the second one" or
// "all of these" and notice what finished or failed since it queued it.
func Stands(runs []Run) string {
	var b strings.Builder
	b.WriteString("\nWhere the work this chat queued stands now, oldest first, as data. Results are numbered by gallery item ID, in the order shown. When something failed since your last reply, say so in a line and offer the sensible next step.\n")
	for _, r := range runs {
		b.WriteString("- " + r.Title + " (" + r.Model + "):")
		if len(r.Items) > 0 {
			b.WriteString(" made items " + strings.Join(r.Items, ", ") + ";")
		}
		if r.Waiting > 0 {
			fmt.Fprintf(&b, " %d still queued or running;", r.Waiting)
		}
		if len(r.Failed) > 0 {
			why := slices.Sorted(slices.Values(r.Failed))
			fmt.Fprintf(&b, " %d failed (%s);", len(why), strings.Join(slices.Compact(why), "; "))
		}
		if r.Gone > 0 {
			fmt.Fprintf(&b, " %d cancelled;", r.Gone)
		}
		b.WriteString("\n")
	}
	return b.String() + "\n"
}
