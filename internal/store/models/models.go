// Package models holds what Studio knows of the models and LoRAs it runs: the names their records give
// them, which are restricted or turned off, how each takes its prompts, the last card Radiance listed
// of each, which LoRAs fit which models, and Studio's model for each role.
package models

import (
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/store/database"
)

// Store is what the database holds of models, with what is kept of them in memory, so there is one.
type Store struct {
	db *database.DB
	// roles are Studio's models for each role (SetRoles); nil until set.
	roles atomic.Pointer[Roles]
	// names counts rebuilds of library_names, which facets group by.
	names atomic.Int64
}

// New is the models of db.
func New(db *database.DB) *Store { return &Store{db: db} }
