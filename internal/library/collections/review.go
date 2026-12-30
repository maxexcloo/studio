package collections

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// MarkReviewed marks a model, LoRA, template or guide reviewed by the administrator asking.
func (s *Service) MarkReviewed(ctx context.Context, a accounts.Account, in recordRef) (records.Entry, error) {
	owner, ok := s.scope(in.Kind, a)
	if !ok || a.Role != accounts.Administrator {
		return records.Entry{}, accounts.ErrForbidden
	}
	var marked records.Entry
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		e := records.Entry{Owner: owner, Kind: in.Kind, ID: in.ID}
		if err := records.MarkReviewed(ctx, tx, e, a.ID); err != nil {
			return err
		}
		var err error
		marked, err = records.Reread(ctx, tx, e)
		return err
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	s.Changed(ctx, core.ItemSaved, marked)
	return marked, nil
}
