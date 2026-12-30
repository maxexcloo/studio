// Package accounts holds who may sign in to Studio and what each may use: accounts and their groups,
// features and models, their sessions and passwords.
package accounts

import (
	"context"

	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Store is what the database holds of accounts.
type Store struct {
	db     *database.DB
	models *models.Store
}

// New is the accounts of db, whose use of a model it checks against what is known of models.
func New(db *database.DB, models *models.Store) *Store { return &Store{db: db, models: models} }

type Account struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Role      string  `json:"role"`
	GroupID   *string `json:"groupId"`
	GroupName *string `json:"groupName"`
	Local     bool    `json:"-"`
	Access    Access  `json:"access"`
}

func (s *Store) Account(ctx context.Context, subject, name string) (Account, error) {
	return s.SignIn(ctx, subject, name, false)
}
