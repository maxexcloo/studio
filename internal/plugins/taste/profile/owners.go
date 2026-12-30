package profile

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// ownerNamed is another account an administrator works on (Administration › Users).
type ownerNamed struct {
	ID int64 `json:"-" path:"id" label:"account"`
}

type ownerEdit struct {
	ownerNamed
	preferences.PreferenceEdit
}

func (s *Service) ReadOwner(ctx context.Context, a accounts.Account, in ownerNamed) (profile, error) {
	if err := s.mayManage(ctx, a, in); err != nil {
		return profile{}, err
	}
	return s.profile(ctx, in.ID)
}

func (s *Service) EditOwner(ctx context.Context, a accounts.Account, in ownerEdit) (profile, error) {
	if err := s.mayManage(ctx, a, in.ownerNamed); err != nil {
		return profile{}, err
	}
	return s.editProfileOf(ctx, in.ID, in.PreferenceEdit)
}

// mayManage refuses anyone but an administrator, and an account that doesn't exist.
func (s *Service) mayManage(ctx context.Context, a accounts.Account, in ownerNamed) error {
	if a.Role != accounts.Administrator {
		return accounts.ErrForbidden
	}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT id FROM accounts WHERE id=?", in.ID).Scan(&in.ID)
	})
	return plugin.Missing(err, preferences.NotFound)
}

// ResetOwner is an administrator's Reset Learnt Taste for another account (Administration › Users).
func (s *Service) ResetOwner(ctx context.Context, a accounts.Account, in ownerNamed) (plugin.None, error) {
	if err := s.mayManage(ctx, a, in); err != nil {
		return plugin.None{}, err
	}
	return plugin.None{}, s.forget(ctx, in.ID, false)
}
