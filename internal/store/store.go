// Package store is Studio's own database. It holds the migrations, opens the file with the parts that each
// keep one subject, and erases an account, which spans them all. Each part imports only those before it:
//
//   - database opens the SQLite file, brings its schema up to date and runs its transactions.
//   - provenance says how a job or an item was made, and has no table.
//   - models holds what Studio knows of the models and LoRAs it runs.
//   - accounts holds who may sign in and what each may use.
//   - characters holds the people an account keeps the same across runs.
//   - voices holds the voices an account keeps to clone again.
//   - settings holds what is chosen rather than made, by Studio and by each account.
//   - recentprompts holds the prompts an account used lately, which the composer offers again.
//   - items holds each finished item and the set it belongs to.
//   - listing holds how the gallery is read, and the collections and views people save.
//   - jobs holds what Studio was asked to make, from the asking to its results, with the line it waits in.
//   - statistics holds what Studio measures.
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
	"github.com/maxexcloo/studio/internal/store/recentprompts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/store/voices"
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
	Prompts    *recentprompts.Store
	Items      *items.Store
	Listing    *listing.Store
	Jobs       *jobs.Store
	Statistics *statistics.Store
	Voices     *voices.Store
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
	s := &Store{DB: db, Statistics: statistics.New(db), Jobs: jobs.New(db, made), Listing: listing.New(db, made, known), Items: made, Prompts: recentprompts.New(db), Settings: settings.New(db, access, known), Characters: characters.New(db), Voices: voices.New(db), Accounts: access, Models: known}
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
