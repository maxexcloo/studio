package chat

import (
	"bytes"
	"embed"
	"io/fs"
)

//go:embed migrations/*.sql
var embedded embed.FS

// migrations are Chat's, whose frozen baseline and history make chat_recreations. The table is the
// assistant's now, which made it already wherever Chat first runs, so they leave the one there alone.
type migrations struct{ fs.FS }

func (m migrations) ReadFile(name string) ([]byte, error) {
	sql, err := fs.ReadFile(m.FS, name)
	return bytes.ReplaceAll(sql, []byte("CREATE TABLE chat_recreations ("), []byte("CREATE TABLE IF NOT EXISTS chat_recreations (")), err
}
