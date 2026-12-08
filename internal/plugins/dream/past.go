package dream

import (
	"database/sql"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// pastResult is one decided result: Studio's own card members and the previous app's Dream items.
type pastResult struct {
	Key       string `json:"key"`
	MediaID   int64  `json:"mediaId"`
	Kind      string `json:"kind"`
	Prompt    string `json:"prompt"`
	Choice    string `json:"choice"`
	DecidedAt int64  `json:"decidedAt"`
	// Hidden is a discarded result Accept can still bring into the gallery.
	Hidden bool `json:"hidden"`
}

// pastWeek counts the last seven days of one kind's cards, and why its dislikes and discards
// happened, most common first.
type pastWeek struct {
	Made    int           `json:"made"`
	Decided int           `json:"decided"`
	Kept    int           `json:"kept"`
	Reasons []reasonCount `json:"reasons"`
}

type reasonCount struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// past is Dream › Past: decided results of one kind, newest first, all, kept (kept or liked) or
// discarded, with the week's counts. The previous app's items read state kept or discarded, a
// super like, and ISO times.
func (s *service) past(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := r.URL.Query()
	kind, choice := query.Get("kind"), query.Get("choice")
	if kind != "image" && kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	if choice != "" && choice != "kept" && choice != "discarded" {
		plugin.Problem(w, http.StatusBadRequest, "Choose kept or discarded")
		return
	}
	const limit = 50
	results := []pastResult{}
	week := pastWeek{Reasons: []reasonCount{}}
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		from := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -6).UnixMilli()
		if err := tx.QueryRowContext(ctx, `SELECT count(*),coalesce(sum(c.status='decided'),0),
			coalesce(sum(c.status='decided' AND EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice IN ('keep','like'))),0)
			FROM dream_cards c WHERE c.account_id=? AND c.kind=? AND c.created_at>=? AND c.status!='withdrawn'`,
			a.ID, kind, from).Scan(&week.Made, &week.Decided, &week.Kept); err != nil {
			return err
		}
		why, err := tx.QueryContext(ctx, `SELECT pass_reason,count(*) FROM dream_cards WHERE account_id=? AND kind=? AND decided_at>=? AND pass_reason!=''
			GROUP BY pass_reason ORDER BY 2 DESC,1`, a.ID, kind, from)
		if err != nil {
			return err
		}
		defer why.Close()
		for why.Next() {
			var row reasonCount
			if err := why.Scan(&row.Reason, &row.Count); err != nil {
				return err
			}
			week.Reasons = append(week.Reasons, row)
		}
		if err := why.Err(); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `WITH past(key,media,choice,decided,prompt,card) AS (
			SELECT 'legacy:'||h.source_key,h.media_id,
			  CASE json_extract(h.value,'$.state') WHEN 'discarded' THEN 'pass'
			    WHEN 'kept' THEN iif(json_extract(h.value,'$.superLiked'),'like','keep') END,
			  CAST(coalesce(unixepoch(json_extract(h.value,'$.decidedAt'),'subsec'),unixepoch(json_extract(h.value,'$.at'),'subsec'),0)*1000 AS INTEGER),
			  coalesce(json_extract(h.value,'$.prompt'),''),0
			FROM dream_legacy_history h WHERE h.account_id=?1 AND h.kind='dream-item'
			UNION ALL
			SELECT 'next:'||printf('%020d:%020d',c.id,m.media_id),m.media_id,m.choice,c.decided_at,c.prompt,1
			FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
			WHERE c.account_id=?1 AND c.kind=?2 AND c.status='decided' AND m.choice!=''
		)
		SELECT p.key,p.media,p.choice,p.decided,p.prompt,p.card AND p.choice='pass' AND x.hidden
		FROM past p JOIN media x ON x.id=p.media AND x.account_id=?1 AND x.kind=?2 AND x.deleted_at IS NULL
		WHERE p.choice IS NOT NULL AND (?3='' OR (?3='kept')=(p.choice!='pass')) AND (?4='' OR p.key<?4)
		ORDER BY p.key DESC LIMIT ?5`, a.ID, kind, choice, query.Get("cursor"), limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			row := pastResult{Kind: kind}
			if err := rows.Scan(&row.Key, &row.MediaID, &row.Choice, &row.DecidedAt, &row.Prompt, &row.Hidden); err != nil {
				return err
			}
			results = append(results, row)
		}
		return rows.Err()
	})
	if replyError(w, err) {
		var next string
		if len(results) > limit {
			results = results[:limit]
			next = results[limit-1].Key
		}
		plugin.JSON(w, http.StatusOK, map[string]any{"results": results, "nextCursor": next, "week": week})
	}
}
