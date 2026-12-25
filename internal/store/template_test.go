package store

import (
	"context"
	"os"
	"path/filepath"
	"sync"
)

var testTemplate = sync.OnceValues(func() ([]byte, error) {
	dir, err := os.MkdirTemp("", "studio-store-template")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "studio.sqlite")
	db, err := Open(context.Background(), path)
	if err != nil {
		return nil, err
	}
	db.Close()
	return os.ReadFile(path)
})

// openTest opens a store at path, copying a pre-migrated template when path does not exist yet.
func openTest(ctx context.Context, path string) (*Store, error) {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		data, err := testTemplate()
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return nil, err
		}
	}
	return Open(ctx, path)
}
