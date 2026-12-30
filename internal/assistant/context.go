package assistant

import (
	"context"
	"database/sql"
	"hash/fnv"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store/database"
)

// trailSteps is how many of a trail's latest steps writers read.
const trailSteps = 12

// Labels of the context that changes on its own as a turn ends, which steadyContext leaves out.
const (
	ChatTitled = "Source chat: "
	ChatReply  = "Assistant context in chat: "
)

// TrailContext lists an Iterate trail's latest steps, oldest first, up to made, an item of it, or
// all of them for 0: each step's title, or what its prompt says.
func (s *Service) TrailContext(ctx context.Context, account int64, trail string, made int64) ([]string, error) {
	var steps []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT coalesce(nullif(trim(s.title),''), m.prompt) step
			 FROM media m LEFT JOIN sets s ON s.id=m.set_id
			 WHERE m.account_id=?1 AND m.origin_ref=?2 AND (?3=0 OR m.id<=?3) AND m.deleted_at IS NULL AND trim(coalesce(nullif(trim(s.title),''), m.prompt))<>''
			 GROUP BY step ORDER BY min(m.id) DESC LIMIT ?4`,
			account, trail, made, trailSteps)
		if err != nil {
			return err
		}
		steps, err = database.Collect(rows, func(rows *sql.Rows) (step string, err error) {
			err = rows.Scan(&step)
			return "Trail step: " + strings.Join(strings.Fields(step), " "), err
		})
		return err
	})
	slices.Reverse(steps)
	return steps, err
}

// steadyContext sums an item's context up without what changes on its own once a turn ends, so
// ideas written from it are known to be out of date only when what was asked, kept or turned down
// has changed.
func steadyContext(origin string) uint64 {
	sum := fnv.New64a()
	for line := range strings.Lines(origin) {
		if !slices.ContainsFunc([]string{ChatTitled, ChatReply, "Series / set: ", "Set notes: "}, func(label string) bool { return strings.HasPrefix(line, label) }) {
			_, _ = sum.Write([]byte(line))
		}
	}
	return sum.Sum64()
}

// sourceContext is a writer's context for a draft: where the item it changes, came from or first
// refers to came from, then the person's own direction.
func (s *Service) sourceContext(ctx context.Context, account int64, input Input) string {
	id := input.MediaID
	if id == 0 {
		id = input.SourceID
	}
	if id == 0 && len(input.ReferenceIDs) > 0 {
		id = input.ReferenceIDs[0]
	}
	if id == 0 {
		return strings.TrimSpace(input.Context)
	}
	item, err := s.Store.Items.Media(ctx, account, id)
	if err != nil {
		return strings.TrimSpace(input.Context)
	}
	return s.combineContext(ctx, account, item, input.Context)
}
