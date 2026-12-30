package store

import (
	"context"
	"embed"
	"io/fs"
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/store/database"
)

//go:embed migrations/*.sql
var embedded embed.FS

// Schema is Studio's own migration set, which Open applies.
var Schema, _ = fs.Sub(embedded, "migrations")

type Store struct {
	*database.DB
	shuffles *recent[[]int64]
	// RankBest orders an account's items, given newest first, for the best sort; nil leaves them so.
	RankBest func(ctx context.Context, account int64, ids []int64) ([]int64, error)
	facets   *recent[revised[GalleryFacets]]
	// counting is held by each query counting a facet, so they take at most half the read connections.
	counting chan struct{}
	// models are Studio's for each role (SetModels); nil until set.
	models atomic.Pointer[Models]
	// names counts rebuilds of library_names, which facets group by.
	names atomic.Int64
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
	s := &Store{DB: db, shuffles: newRecent[[]int64](16), facets: newRecent[revised[GalleryFacets]](32),
		samples: make(chan ModelSample, 256), counting: make(chan struct{}, 6)}
	if err := s.titleUntitled(ctx); err != nil {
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

// Names counts rebuilds of the names media's models and LoRAs go by.
func (s *Store) Names() int64 { return s.names.Load() }
