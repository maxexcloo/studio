// Package migrations holds Library's schema changes. baseline.sql and history.sql are frozen; a change is a
// new numbered file.
package migrations

import "embed"

// Files are the migrations, for database.MigratePlugin.
//
//go:embed *.sql
var Files embed.FS
