// Package migrations holds Chat's schema changes. baseline.sql and history.sql are frozen; a change is a
// new numbered file.
package migrations

import (
	"bytes"
	"embed"
	"io/fs"
)

//go:embed *.sql
var embedded embed.FS

// Files are the migrations, for database.MigratePlugin.
var Files = files{embedded}

// files are Chat's, whose frozen baseline and history make chat_recreations. The table is the
// assistant's now, which made it already wherever Chat first runs, so they leave the one there alone.
type files struct{ fs.FS }

func (m files) ReadFile(name string) ([]byte, error) {
	sql, err := fs.ReadFile(m.FS, name)
	return bytes.ReplaceAll(sql, []byte("CREATE TABLE chat_recreations ("), []byte("CREATE TABLE IF NOT EXISTS chat_recreations (")), err
}
