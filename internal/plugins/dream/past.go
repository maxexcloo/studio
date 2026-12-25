package dream

import (
	"database/sql"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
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
}

// past is Dream › Past: decided results of one kind or of both, newest first, all, kept (kept or
// liked) or discarded.
func (s *service) past(w http.ResponseWriter, r *http.Request, a store.Account) {
	query := r.URL.Query()
	kind, choice := query.Get("kind"), query.Get("choice")
	if kind != "" && kind != "image" && kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	if choice != "" && choice != "kept" && choice != "discarded" {
		plugin.Problem(w, http.StatusBadRequest, "Choose kept or discarded")
		return
	}
	const limit = 50
	results := []pastResult{}
	ctx := r.Context()
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `WITH past(key,media,choice,decided,prompt,reason) AS (
			SELECT 'next:'||printf('%020d:%020d',c.id,m.media_id),m.media_id,m.choice,c.decided_at,c.prompt,iif(c.decided_by='dream' AND m.choice='pass',c.pass_reason,'')
			FROM dream_cards c JOIN dream_members m ON m.card_id=c.id
			WHERE c.account_id=?1 AND (?2='' OR c.kind=?2) AND c.status='decided' AND m.choice!=''
		)
		SELECT p.key,p.media,x.kind,p.choice,p.decided,p.prompt,p.choice='pass' AND x.hidden,p.reason
		FROM past p JOIN media x ON x.id=p.media AND x.account_id=?1 AND (?2='' OR x.kind=?2) AND x.deleted_at IS NULL
		WHERE (?3='' OR (?3='kept')=(p.choice!='pass')) AND (?4='' OR p.key<?4)
		ORDER BY p.key DESC LIMIT ?5`, a.ID, kind, choice, query.Get("cursor"), limit+1)
		if err != nil {
			return err
		}
		results, err = store.Collect(rows, func(rows *sql.Rows) (pastResult, error) {
			var row pastResult
			err := rows.Scan(&row.Key, &row.MediaID, &row.Kind, &row.Choice, &row.DecidedAt, &row.Prompt, &row.Hidden, &row.Reason)
			return row, err
		})
		return err
	})
	if replyError(w, err) {
		var next string
		if len(results) > limit {
			results = results[:limit]
			next = results[limit-1].Key
		}
		plugin.JSON(w, http.StatusOK, map[string]any{"results": results, "nextCursor": next})
	}
}
