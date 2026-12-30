package listing

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

type Collection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Count is how many of its items the gallery lists, and Kinds how many of each kind.
	Count int            `json:"count"`
	Kinds map[string]int `json:"kinds"`
}

// collectionKinds counts what a collection c lists by kind, as an object.
var collectionKinds = `(SELECT json_group_object(kind, n) FROM (SELECT m.kind AS kind, count(*) AS n
	   FROM gallery_collection_media r JOIN media m ON m.id=r.media_id
	   WHERE r.account_id=c.account_id AND r.collection_id=c.id AND ` + fmt.Sprintf(runMember, "m") + ` GROUP BY m.kind))`

func (c *Collection) counted(kinds string) error {
	c.Count, c.Kinds = 0, nil
	err := json.Unmarshal([]byte(kinds), &c.Kinds)
	for _, n := range c.Kinds {
		c.Count += n
	}
	return err
}

func (s *Store) Collections(ctx context.Context, account int64) ([]Collection, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT c.id,c.name,`+collectionKinds+` FROM gallery_collections c
	   WHERE c.account_id=? ORDER BY c.name,c.id`, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Collection, error) {
		var c Collection
		var kinds string
		if err := rows.Scan(&c.ID, &c.Name, &kinds); err != nil {
			return c, err
		}
		return c, c.counted(kinds)
	})
}

// askedMedia is the items a list of IDs (?2) stands for among an account's (?1): an upscaled copy
// stands for the item it belongs to, as in items.Visible.
const askedMedia = `SELECT DISTINCT iif(m.hidden=1 AND m.action='upscale',coalesce(m.parent_id,m.id),j.value) AS id
	   FROM json_each(?2) j LEFT JOIN media m ON m.id=j.value AND m.account_id=?1`

// CollectionsHolding is the IDs of the account's collections that hold every one of ids.
func (s *Store) CollectionsHolding(ctx context.Context, account int64, ids []int64) ([]string, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `WITH asked AS (`+askedMedia+`)
	   SELECT r.collection_id FROM gallery_collection_media r WHERE r.account_id=?1 AND r.media_id IN (SELECT id FROM asked)
	   GROUP BY r.collection_id HAVING count(*)=(SELECT count(*) FROM asked) ORDER BY r.collection_id`, account, database.JSONIDs(ids))
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var id string
		err := rows.Scan(&id)
		return id, err
	})
}

func (s *Store) SaveCollection(ctx context.Context, account int64, c Collection, ids *[]int64) (Collection, error) {
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gallery_collections VALUES (?,?,?)
		   ON CONFLICT(account_id,id) DO UPDATE SET name=excluded.name`, account, c.ID, c.Name); err != nil {
			return err
		}
		if ids != nil {
			if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media WHERE account_id=? AND collection_id=?`, account, c.ID); err != nil {
				return err
			}
			if err := collectMedia(ctx, tx, account, c.ID, *ids); err != nil {
				return err
			}
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

// ChangeCollectionMedia adds or removes ids in one transaction, leaving other members untouched.
// Adding refuses media the account cannot see; adding a member twice is harmless.
func (s *Store) ChangeCollectionMedia(ctx context.Context, account int64, id string, ids []int64, add bool) (Collection, error) {
	c := Collection{ID: id}
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT name FROM gallery_collections WHERE account_id=? AND id=?`, account, id).Scan(&c.Name); err != nil {
			return err
		}
		if add {
			if err := collectMedia(ctx, tx, account, id, ids); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `DELETE FROM gallery_collection_media
		   WHERE account_id=?1 AND collection_id=?3 AND media_id IN (`+askedMedia+`)`, account, database.JSONIDs(ids), id); err != nil {
			return err
		}
		return countCollection(ctx, tx, account, &c)
	})
	return c, err
}

// collectMedia adds the visible items ids stand for to a collection.
func collectMedia(ctx context.Context, tx *sql.Tx, account int64, id string, ids []int64) error {
	ids, err := items.Visible(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO gallery_collection_media SELECT ?1,?2,j.value FROM json_each(?3) j
	   WHERE true ON CONFLICT DO NOTHING`, account, id, database.JSONIDs(ids))
	return err
}

func countCollection(ctx context.Context, tx *sql.Tx, account int64, c *Collection) error {
	var kinds string
	if err := tx.QueryRowContext(ctx, `SELECT `+collectionKinds+` FROM gallery_collections c WHERE c.account_id=? AND c.id=?`,
		account, c.ID).Scan(&kinds); err != nil {
		return err
	}
	return c.counted(kinds)
}

func (s *Store) DeleteCollection(ctx context.Context, account int64, id string) error {
	return s.db.WriteDB.QueryRowContext(ctx, `DELETE FROM gallery_collections WHERE account_id=? AND id=? RETURNING id`, account, id).Scan(&id)
}
