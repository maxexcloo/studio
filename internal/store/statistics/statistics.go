// Package statistics holds what Studio measures: how long models take and how often they fail, what
// their benchmarks scored and which benchmark runs wait, and what each account has made and how much room it takes.
package statistics

import "github.com/maxexcloo/studio/internal/store/database"

// Store reads and writes how requests ran and the benchmarks, and counts what each account has made. How
// requests ran waits in memory until KeepSamples writes it.
type Store struct {
	db *database.DB
	// samples holds how requests ran until KeepSamples writes them.
	samples chan ModelSample
}

// New is the statistics of db.
func New(db *database.DB) *Store {
	return &Store{db: db, samples: make(chan ModelSample, 256)}
}
