package review

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// upscaleSince is how far back Upscale Kept Results reaches for kept results without an upscale.
const upscaleSince = 7 * 24 * time.Hour

// UpscaleNext queues Upscale Kept Results' upscale of one result kept or liked in Dream this past
// week without one, on the first upscaler Radiance serves for its kind, once non-Dream work
// has been idle for the image delay and no other Dream upscale waits or runs. Each that
// finishes wakes Dream for the next. A character's pictures are references, so they stay as made.
func (s *Service) UpscaleNext(ctx context.Context, a accounts.Account, state wire.AccountState, idle bool, now time.Time) error {
	if state.Effective.UpscaleKept == "off" || !idle {
		return nil
	}
	var candidates []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND dm.choice IN ('keep','like') AND c.decided_at>=?2 AND c.source!='character' AND m.deleted_at IS NULL
			AND m.upscale_id IS NULL AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.account_id=?1 AND j.kind='upscale' AND j.parent_id=m.id)
			AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.account_id=?1 AND j.kind='upscale' AND j.origin='dream' AND j.status IN ('queued','running','cancelling'))
			ORDER BY c.decided_at DESC LIMIT 20`, a.ID, now.Add(-upscaleSince).UnixMilli())
		if err != nil {
			return err
		}
		candidates, err = database.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id int64
			return id, rows.Scan(&id)
		})
		return err
	})
	if err != nil || len(candidates) == 0 {
		return err
	}
	for _, media := range candidates {
		item, err := s.Store.Items.Media(ctx, a.ID, media)
		if err != nil {
			continue
		}
		size := ""
		switch {
		case state.Effective.UpscaleKept == "4x":
			size = "4x"
		case state.Effective.UpscaleKept == "auto" && item.Kind == "image":
			size = "4096"
		}
		started, err := s.Queue.UpscaleIdle(ctx, a, item, size, "")
		if err != nil {
			slog.Warn("Dream could not upscale a kept result", "media", media, "error", err)
		}
		if err != nil || started {
			return nil
		}
	}
	return nil
}

// HoldsUpgrades reports whether the upgrades of an account's liked drafts wait for Dream's hours, as
// they do only where Dream runs for it.
func (s *Service) HoldsUpgrades(ctx context.Context, a accounts.Account) bool {
	if s.Hours.Next(time.Now()).IsZero() || !a.Access.Features["dream"] {
		return false
	}
	var state wire.AccountState
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		state, err = s.ReadState(ctx, tx, a)
		return err
	})
	return err != nil || !state.Paused
}
