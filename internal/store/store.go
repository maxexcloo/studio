package store

import (
	"context"
	"embed"
	"io/fs"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
)

//go:embed migrations/*.sql
var embedded embed.FS

// Schema is Studio's own migration set, which Open applies.
var Schema, _ = fs.Sub(embedded, "migrations")

type Store struct {
	*database.DB
	Accounts   *accounts.Store
	Models     *models.Store
	Characters *characters.Store
	Settings   *settings.Store
	Items      *items.Store
	Listing    *listing.Store
	Jobs       *jobs.Store

	// samples holds how requests ran until KeepSamples writes them.
	samples chan ModelSample
}

func Open(ctx context.Context, path string) (*Store, error) {
	return OpenWithDriver(ctx, path, "sqlite")
}

func OpenWithDriver(ctx context.Context, path, driver string) (*Store, error) {
	db, err := database.Open(ctx, path, driver, Schema)
	if err != nil {
		return nil, err
	}
	known := models.New(db)
	access := accounts.New(db, known)
	made := items.New(db)
	s := &Store{DB: db, Jobs: jobs.New(db, made), Listing: listing.New(db, made, known), Items: made, Settings: settings.New(db, access, known), Characters: characters.New(db), Accounts: access, Models: known, samples: make(chan ModelSample, 256)}
	if err := s.Items.TitleUntitled(ctx); err != nil {
		s.Close()
		return nil, err
	}
	// Gathers the statistics the planner needs to look media up by ID rather than walk an account.
	if _, err := s.WriteDB.ExecContext(ctx, "PRAGMA optimize=0x10002"); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}
