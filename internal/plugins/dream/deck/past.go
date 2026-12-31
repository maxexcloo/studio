package deck

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// pastResult is one decided result: a member of one of Studio's decided cards.
type pastResult struct {
	Key       string `json:"key"`
	MediaID   int64  `json:"mediaId"`
	Kind      string `json:"kind"`
	Prompt    string `json:"prompt"`
	Choice    string `json:"choice"`
	DecidedAt int64  `json:"decidedAt"`
	// Hidden is a discarded result Accept can still bring into the gallery.
	Hidden bool `json:"hidden"`
	// Reason is why Dream set the result aside by itself: similar or glitch.
	Reason string `json:"reason,omitempty"`
	// Fault is what a vision model found wrong with it, where that is why.
	Fault string `json:"fault,omitempty"`
}

// faultOf is what a vision model found wrong with the item x where Dream set the card c aside by
// itself for it.
const faultOf = `iif(c.decided_by='dream' AND c.pass_reason='glitch',coalesce((SELECT coalesce(nullif(q.fault,''),q.placement_fault) FROM dream_quality q WHERE q.media_id=x.id),''),'')`

type PastQuery struct {
	Kind   string
	Cursor string
}

type pastPage struct {
	Results    []pastResult `json:"results"`
	NextCursor string       `json:"nextCursor"`
}

// Past is what the dream tool lists of Discards, of one kind or of both, newest first.
func (s *Service) Past(ctx context.Context, a accounts.Account, in PastQuery) (pastPage, error) {
	if in.Kind != "" && in.Kind != "image" && in.Kind != "video" {
		return pastPage{}, plugin.ToolError{Message: "Choose image or video"}
	}
	const limit = 50
	results := []pastResult{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH past(key,media,choice,decided,prompt,reason,fault) AS (
			SELECT 'next:'||printf('%020d:%020d',c.id,m.media_id),m.media_id,m.choice,c.decided_at,c.prompt,iif(c.decided_by='dream' AND m.choice='pass',c.pass_reason,''),`+faultOf+`
			FROM dream_cards c JOIN dream_members m ON m.card_id=c.id JOIN media x ON x.id=m.media_id
			WHERE c.account_id=?1 AND (?2='' OR c.kind=?2) AND c.status='decided' AND m.choice='pass'
		)
		SELECT p.key,p.media,x.kind,p.choice,p.decided,p.prompt,p.choice='pass' AND x.hidden,p.reason,p.fault
		FROM past p JOIN media x ON x.id=p.media AND x.account_id=?1 AND (?2='' OR x.kind=?2) AND x.deleted_at IS NULL
		WHERE ?3='' OR p.key<?3
		ORDER BY p.key DESC LIMIT ?4`, a.ID, in.Kind, in.Cursor, limit+1)
		if err != nil {
			return err
		}
		results, err = database.Collect(rows, func(rows *sql.Rows) (pastResult, error) {
			var row pastResult
			err := rows.Scan(&row.Key, &row.MediaID, &row.Kind, &row.Choice, &row.DecidedAt, &row.Prompt, &row.Hidden, &row.Reason, &row.Fault)
			return row, err
		})
		return err
	})
	out := pastPage{Results: results}
	if len(results) > limit {
		out.Results, out.NextCursor = results[:limit], results[limit-1].Key
	}
	return out, err
}

// Discarded narrows a gallery filter to the discards still held, those decided last first.
func (s *Service) Discarded(ctx context.Context, account int64, f *listing.GalleryFilter) error {
	f.IDs, f.Chosen, f.Discards = nil, true, map[int64]listing.Discard{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT x.id,iif(c.decided_by='dream',c.pass_reason,''),`+faultOf+` FROM dream_cards c
			JOIN dream_members m ON m.card_id=c.id JOIN media x ON x.id=m.media_id AND x.account_id=c.account_id AND x.deleted_at IS NULL
			WHERE c.account_id=? AND c.status='decided' AND m.choice='pass' ORDER BY c.id DESC,x.id DESC`, account)
		if err != nil {
			return err
		}
		f.IDs, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) {
			var why listing.Discard
			if err = rows.Scan(&id, &why.Reason, &why.Fault); why.Reason != "" {
				f.Discards[id] = why
			}
			return id, err
		})
		return err
	})
	if len(f.IDs) == 0 {
		// No IDs would list everything; this one lists nothing.
		f.IDs = []int64{0}
	}
	return err
}
