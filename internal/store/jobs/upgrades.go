package jobs

import (
	"context"
	"database/sql"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// OwedUpgrade is a liked draft without an upgrade, and when it was liked, in Unix milliseconds.
type OwedUpgrade struct{ Account, Media, LikedAt int64 }

// OwedUpgrades lists the bulk drafts of up to pixels liked since a time that have no upgrade, the
// first liked first. One has its upgrade once it is upscaled or made again larger, and a failed or
// cancelled try stands until the draft is liked anew. An account with an upgrade under way is left out.
func (s *Store) OwedUpgrades(ctx context.Context, since time.Time, pixels int) ([]OwedUpgrade, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, `WITH liked AS MATERIALIZED (
			SELECT m.id,m.account_id,m.width*m.height AS size,(SELECT v.created_at FROM media_verdicts v WHERE v.media_id=m.id ORDER BY v.id DESC LIMIT 1) AS at
			FROM accounts a JOIN media m ON m.account_id=a.id WHERE m.kind='image' AND m.verdict='star' AND m.hidden=0 AND (m.deleted_at IS NOT NULL)=0
			AND m.draft=1 AND m.upscale_id IS NULL AND m.width*m.height BETWEEN 1 AND ?2
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE account_id=a.id AND status IN ('queued','running','cancelling') AND `+provenance.UpgradeJobSQL+`))
		SELECT l.account_id,l.id,l.at FROM liked l WHERE l.at>=?1
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE parent_id=l.id AND (
				(kind='upscale' OR `+provenance.UpgradeJobSQL+`) AND status NOT IN ('failed','cancelled')
				OR action='recreate' AND status IN ('queued','running','cancelling')
				OR `+provenance.UpgradeJobSQL+` AND created_at>=l.at))
			AND NOT EXISTS (SELECT 1 FROM media c WHERE c.account_id=l.account_id AND c.parent_id=l.id AND c.action='recreate'
				AND c.deleted_at IS NULL AND c.width*c.height>l.size)
		ORDER BY l.account_id,l.at,l.id`, since.UnixMilli(), pixels)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (OwedUpgrade, error) {
		var owed OwedUpgrade
		err := rows.Scan(&owed.Account, &owed.Media, &owed.LikedAt)
		return owed, err
	})
}

// UnwantedUpgrades lists the waiting upgrades of drafts no longer liked or in the gallery.
func (s *Store) UnwantedUpgrades(ctx context.Context) ([]Job, error) {
	return s.jobs(ctx, jobsSummaryColumns, `WHERE status='queued' AND `+provenance.UpgradeJobSQL+` AND NOT EXISTS (SELECT 1 FROM media m
		WHERE m.id=jobs.parent_id AND m.verdict='star' AND m.hidden=0 AND m.deleted_at IS NULL)`)
}
