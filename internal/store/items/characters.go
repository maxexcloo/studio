package items

import (
	"context"
	"database/sql"
	"slices"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
)

// mediaCharacters lists who an item shows, reading shown_characters' two sides by the item, which
// the view can't in a subquery that aggregates.
const mediaCharacters = `(SELECT json_group_array(id) FROM (SELECT character_id AS id FROM media_characters WHERE media_id = media.id
	UNION SELECT c.id FROM characters c WHERE c.account_id = media.account_id AND media.id IN (c.face, c.body, c.scene, c.angle, c.expressions, c.turnaround)))`

// showing sets who each item shows, as mediaCharacters lists them, in one read of the characters.
func showing(ctx context.Context, db database.Querier, items []Media) error {
	if len(items) == 0 {
		return nil
	}
	ids, at := make([]int64, len(items)), make(map[int64]*Media, len(items))
	var accounts []int64
	for i := range items {
		m := &items[i]
		ids[i], at[m.ID] = m.ID, m
		if !slices.Contains(accounts, m.AccountID) {
			accounts = append(accounts, m.AccountID)
		}
	}
	rows, err := db.QueryContext(ctx, "SELECT media_id, character_id FROM media_characters WHERE media_id IN (SELECT value FROM json_each(?))", database.JSONIDs(ids))
	if err != nil {
		return err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var media, character int64
		if err := rows.Scan(&media, &character); err != nil {
			return none, err
		}
		at[media].Characters = append(at[media].Characters, character)
		return none, nil
	}); err != nil {
		return err
	}
	// A character's own pictures show it too.
	rows, err = db.QueryContext(ctx, `SELECT id, account_id, coalesce(face, 0), coalesce(body, 0), coalesce(scene, 0), coalesce(angle, 0), coalesce(expressions, 0), coalesce(turnaround, 0)
		FROM characters WHERE account_id IN (SELECT value FROM json_each(?))`, database.JSONIDs(accounts))
	if err != nil {
		return err
	}
	if _, err := database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var character, account int64
		var pictures [6]int64
		if err := rows.Scan(&character, &account, &pictures[0], &pictures[1], &pictures[2], &pictures[3], &pictures[4], &pictures[5]); err != nil {
			return none, err
		}
		for _, picture := range pictures {
			if m := at[picture]; m != nil && m.AccountID == account {
				m.Characters = append(m.Characters, character)
			}
		}
		return none, nil
	}); err != nil {
		return err
	}
	for i := range items {
		slices.Sort(items[i].Characters)
		items[i].Characters = slices.Compact(items[i].Characters)
	}
	return nil
}

// keepCharacters records who a new item shows: what its job said, else, for one no job made, such as
// a frame, cut or joined clip, those of the items it came from.
func keepCharacters(ctx context.Context, tx *sql.Tx, m *Media) ([]int64, error) {
	var items []int64
	if m.Characters == nil {
		if m.ParentID != nil {
			items = append(items, *m.ParentID)
		} else {
			for _, ref := range m.Settings.References {
				items = append(items, ref.ID)
			}
		}
	}
	ids, err := characters.Shown(ctx, tx, m.AccountID, m.Characters, items)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_characters(media_id, character_id) VALUES (?, ?)", m.ID, id); err != nil {
			return nil, err
		}
	}
	slices.Sort(ids)
	return ids, nil
}
