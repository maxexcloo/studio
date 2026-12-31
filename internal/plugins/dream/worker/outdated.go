package worker

import (
	"context"
	"database/sql"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
)

// Dream picks a card just before it runs and holds at most one ahead of each kind, so each pick knows what was
// made and judged before it. One of its own that waits while the person says something that touches it is
// dropped and picked again; what they asked for (More Like This, a saved item, what was added to a project, a
// remake or a continuation) stays.

// ownPicks is SQL for the waiting cards, as c, that Dream picked itself. ?1 is the account.
const ownPicks = `c.account_id=?1 AND c.status='pending' AND c.source IN ('explore','taste','project','animate','comparison') AND c.reason NOT LIKE 'Trying %'`

// outdatedPicks are Dream's waiting picks that a dislike since they were written touches, as the disliked result
// came from the same like or source, or loaded a LoRA they load, or whose source is no longer one to use. A
// Glitch says nothing of the pick, nor does losing a comparison.
func outdatedPicks(ctx context.Context, tx *sql.Tx, account int64) ([]int64, error) {
	return cardIDs(tx.QueryContext(ctx, `SELECT c.id FROM dream_cards c WHERE `+ownPicks+` AND (
		EXISTS(SELECT 1 FROM media s WHERE s.id=c.source_id AND (s.verdict='hide' OR s.hidden OR s.deleted_at IS NOT NULL))
		OR EXISTS(SELECT 1 FROM dream_cards d JOIN dream_members m ON m.card_id=d.id WHERE d.account_id=?1 AND d.status='decided' AND d.decided_by='you'
			AND d.decided_at>c.created_at AND d.verdict NOT IN ('winner','rate') AND d.pass_reason!='glitch' AND m.choice='pass'
			AND (m.media_id=c.source_id OR d.source_id=c.source_id OR d.inputs->>'$.likes[0]'=c.inputs->>'$.likes[0]'
				OR EXISTS(SELECT 1 FROM media_loras l JOIN json_each(c.inputs,'$.params.loras') p ON p.value->>'name'=l.name WHERE l.media_id=m.media_id))))`, account))
}

// TasteChanged drops Dream's waiting picks once a person edits or clears their Taste, which they were made
// without.
func (s *Service) TasteChanged(account int64, value any) {
	change, ok := value.(plugin.TasteChange)
	if !ok || !slices.Contains([]string{"notes", "preferences", "reset", "cleared"}, change.Action) {
		return
	}
	var ids []int64
	err := s.Store.Read(s.Context, func(tx *sql.Tx) (err error) {
		ids, err = cardIDs(tx.QueryContext(s.Context, "SELECT c.id FROM dream_cards c WHERE "+ownPicks, account))
		return err
	})
	if err == nil && len(ids) > 0 {
		if err = s.Withdraw(s.Context, account, "pending", ids); err == nil {
			s.Signal(account)
		}
	}
	if err != nil && s.Context.Err() == nil {
		slog.Warn("Dream could not drop picks made before a change in Taste", "account", account, "error", err)
	}
}
