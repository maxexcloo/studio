package listing

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/maxexcloo/studio/internal/store/items"
)

// runMember keeps an item of alias's run that the gallery lists by default.
const runMember = `%[1]s.hidden = 0 AND %[1]s.deleted_at IS NULL AND %[1]s.verdict <> 'hide' AND %[1]s.review <> 'archived'`

// chatStacks counts, onto each item, the items of its kind its chat made.
func (s *Store) chatStacks(ctx context.Context, account int64, items []items.Media) error {
	chats := make([]string, len(items))
	for i, m := range items {
		chats[i] = m.OriginRef
	}
	raw, _ := json.Marshal(chats)
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT n.origin_ref, n.kind, count(*) FROM media n INDEXED BY media_origin_ref
		WHERE n.account_id = ? AND n.origin_ref IN (SELECT value FROM json_each(?)) AND n.origin_ref <> '' AND n.origin = 'chat' AND `+fmt.Sprintf(runMember, "n")+` GROUP BY 1, 2`, account, string(raw))
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := map[[2]string]int{}
	for rows.Next() {
		var chat, kind string
		var n int
		if err := rows.Scan(&chat, &kind, &n); err != nil {
			return err
		}
		counts[[2]string{chat, kind}] = n
	}
	for i, m := range items {
		items[i].Stack = counts[[2]string{m.OriginRef, m.Kind}]
	}
	return rows.Err()
}

// comparisonMembers lists, by comparison and kind, the items of the comparisons in use that the
// gallery lists by default; an item in several belongs to the newest, as its ComparisonID says.
// CROSS JOIN keeps to looking each compared item up, as few are, over reading the gallery for each.
var comparisonMembers = `SELECT max(c.comparison_id) AS comparison, n.kind AS kind, n.id AS id
	FROM (SELECT comparison_id, media_id FROM compared_media WHERE NOT archived
		UNION ALL SELECT v.comparison_id, m.id FROM compared_media v JOIN media m ON m.job_id = v.job_id WHERE NOT v.archived) c
	CROSS JOIN media n ON n.id = c.media_id WHERE ` + fmt.Sprintf(runMember, "n") + ` GROUP BY n.id`

// comparisonStacks sets, onto each item, the comparison it stands for and how many items of its
// kind that holds.
func (s *Store) comparisonStacks(ctx context.Context, items []items.Media) error {
	ids := make([]int64, len(items))
	at := make(map[int64]int, len(items))
	for i, m := range items {
		ids[i], at[m.ID] = m.ID, i
	}
	raw, _ := json.Marshal(ids)
	rows, err := s.db.ReadDB.QueryContext(ctx, `WITH members AS (`+comparisonMembers+`)
		SELECT l.id, l.comparison, (SELECT count(*) FROM members n WHERE n.comparison = l.comparison AND n.kind = l.kind)
		FROM members l WHERE l.id IN (SELECT value FROM json_each(?))`, string(raw))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, comparison int64
		var n int
		if err := rows.Scan(&id, &comparison, &n); err != nil {
			return err
		}
		items[at[id]].ComparisonID, items[at[id]].Stack = &comparison, n
	}
	return rows.Err()
}
