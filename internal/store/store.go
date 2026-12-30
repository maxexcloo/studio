package store

import (
	"context"
	"embed"
	"io/fs"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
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

	shuffles *recent[[]int64]
	// RankBest orders an account's items, given newest first, for the best sort; nil leaves them so.
	RankBest func(ctx context.Context, account int64, ids []int64) ([]int64, error)
	facets   *recent[revised[GalleryFacets]]
	// counting is held by each query counting a facet, so they take at most half the read connections.
	counting chan struct{}
	// samples holds how requests ran until KeepSamples writes them.
	samples chan ModelSample
}

// revised is a value computed from an account's media at a media revision.
type revised[V any] struct {
	revision int64
	value    V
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
	s := &Store{DB: db, Items: items.New(db), Settings: settings.New(db, access, known), Characters: characters.New(db), Accounts: access, Models: known, shuffles: newRecent[[]int64](16), facets: newRecent[revised[GalleryFacets]](32),
		samples: make(chan ModelSample, 256), counting: make(chan struct{}, 6)}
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
