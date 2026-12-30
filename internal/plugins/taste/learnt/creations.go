package learnt

import (
	"cmp"
	"context"
	"database/sql"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// How much what a person makes teaches beside a rating's 1: something they made again from, edited,
// animated or collected; something still there a day later; and something they deleted within a day.
const (
	reusedWeight    = .4
	keptWeight      = .1
	discardedWeight = -.2
	maxCreations    = 80
	// creationShare is the most creations may weigh together, as a share of the ratings' weight.
	creationShare = .5
)

// creations reads what the person's own unrated results teach, each prompt once by its best result.
// An upgrade Studio made of a liked draft teaches nothing.
func creations(ctx context.Context, tx *sql.Tx, account int64) ([]sample, error) {
	rows, err := tx.QueryContext(ctx, `WITH since AS (SELECT coalesce((SELECT reset_at FROM taste_resets WHERE account_id=?1),0) AS at),
		latest AS (SELECT * FROM media WHERE account_id=?1 AND (deleted_at IS NOT NULL)=0 AND hidden=0 AND verdict='neutral' AND kind<>'audio'
			AND origin IN ('composer','chat') AND action IN ('','edit','recreate','animate','extend') AND prompt<>''
			AND created_at>(SELECT at FROM since) AND NOT EXISTS (SELECT 1 FROM jobs WHERE id=media.job_id AND `+provenance.UpgradeJobSQL+`)),
		made AS (SELECT *,EXISTS(SELECT 1 FROM media c WHERE c.account_id=?1 AND c.parent_id=m.id AND c.action<>'upscale' AND c.origin<>'dream'
				AND NOT EXISTS (SELECT 1 FROM jobs WHERE id=c.job_id AND `+provenance.UpgradeJobSQL+`))
				OR EXISTS(SELECT 1 FROM gallery_collection_media g WHERE g.media_id=m.id) AS reused FROM latest m
			WHERE NOT EXISTS (SELECT 1 FROM taste_choices c WHERE c.media_id=m.id)),
		taught AS (SELECT * FROM made WHERE reused OR created_at<?2 ORDER BY created_at DESC,id DESC LIMIT ?3)
		SELECT id,prompt,title,model,created_at,iif(reused,?4,?5) AS weight,kind,path,width,height,
			(SELECT json_group_array(name) FROM media_loras WHERE media_id=taught.id),caption,tags,origin FROM taught
		UNION ALL SELECT 0,prompt,title,model,created_at,?6,kind,'',width,height,loras,caption,tags,'' FROM taste_discards
			WHERE account_id=?1 AND created_at>(SELECT at FROM since)
		ORDER BY weight DESC,id DESC`, account, time.Now().Add(-24*time.Hour).UnixMilli(), maxCreations, reusedWeight, keptWeight, discardedWeight)
	if err != nil {
		return nil, err
	}
	all, err := database.Collect(rows, func(rows *sql.Rows) (sample, error) {
		item, err := scanSample(rows)
		item.made = true
		return item, err
	})
	seen := map[string]bool{}
	return slices.DeleteFunc(all, func(item sample) bool {
		key := strings.ToLower(strings.TrimSpace(item.prompt))
		repeat := seen[key]
		seen[key] = true
		return repeat
	}), err
}

// bound scales creations so they never outweigh creationShare of the ratings; without ratings they
// weigh one together.
func bound(made, rated []sample) {
	total := func(list []sample) (sum float64) {
		for _, item := range list {
			sum += math.Abs(item.weight)
		}
		return sum
	}
	most, sum := cmp.Or(creationShare*total(rated), 1), total(made)
	if sum <= most {
		return
	}
	for i := range made {
		made[i].weight *= most / sum
	}
}
