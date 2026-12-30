package items

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/store/models"
)

// ModelUse is how many items a model made and when it made the newest, in Unix milliseconds.
type ModelUse struct {
	Count  int
	LastAt int64
}

// ModelUses are the models that made the account's gallery items, by each spelling the Library knows
// of a model, all of which share its count. Hidden and deleted items, and those brought in from
// elsewhere, don't count.
func (s *Store) ModelUses(ctx context.Context, account int64) (map[string]ModelUse, error) {
	out := map[string]ModelUse{}
	err := s.db.Read(ctx, func(tx *sql.Tx) error {
		// The terms on hidden and deleted_at are media_listed's own, which covers the count.
		rows, err := tx.QueryContext(ctx, `WITH made AS (
				SELECT model, count(*) AS uses, max(created_at) AS latest FROM media
				WHERE account_id=? AND hidden=0 AND (deleted_at IS NOT NULL)=0 AND model<>''
					AND origin NOT IN ('upload','share','import','civitai','reddit')
				GROUP BY model
			), records AS (
				SELECT `+models.Resolved("model", "made.model")+` AS id, sum(uses) AS uses, max(latest) AS latest FROM made GROUP BY 1
			)
			SELECT id, uses, latest FROM records
			UNION SELECT n.alias, r.uses, r.latest FROM records r JOIN library_names n ON n.kind='model' AND n.id=r.id`, account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var model string
			var use ModelUse
			if err := rows.Scan(&model, &use.Count, &use.LastAt); err != nil {
				return err
			}
			out[model] = use
		}
		return rows.Err()
	})
	return out, err
}
