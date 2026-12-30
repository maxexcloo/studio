// Package settings holds what is chosen rather than made: Studio's runtime settings and the defaults
// new work starts with, and each account's preferences, chat presets and recipes.
package settings

import (
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

// Store is what the database holds of settings.
type Store struct {
	db       *database.DB
	accounts *accounts.Store
	models   *models.Store
}

// New is the settings of db. Which presets and models an account may see is asked of its access and
// of what is known of models.
func New(db *database.DB, accounts *accounts.Store, models *models.Store) *Store {
	return &Store{db: db, accounts: accounts, models: models}
}
