//go:build sqlitecompare && cgo

package store

import (
	"context"
	"fmt"
	"math"
	"path/filepath"
	"sync"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

func BenchmarkSQLite(b *testing.B) {
	for _, driver := range []string{"sqlite", "sqlite3"} {
		for _, concurrent := range []bool{false, true} {
			mode := "InsertList"
			if concurrent {
				mode = "ConcurrentReads"
			}
			b.Run(driver+"/"+mode, func(b *testing.B) {
				for b.Loop() {
					benchmarkSQLite(b, driver, concurrent)
				}
			})
		}
	}
}

func benchmarkSQLite(b *testing.B, driver string, concurrent bool) {
	b.Helper()
	b.StopTimer()
	defer b.StartTimer()
	ctx := context.Background()
	dsn := "file:" + filepath.Join(b.TempDir(), "studio.db")
	if driver == "sqlite" {
		dsn += "?_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)&_pragma=synchronous(NORMAL)"
	} else {
		dsn += "?_busy_timeout=5000&_foreign_keys=on&_synchronous=NORMAL"
	}
	s, err := open(ctx, driver, dsn)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	a, err := s.Account(ctx, "local", "Studio")
	if err != nil {
		b.Fatal(err)
	}
	m := Media{AccountID: a.ID, Kind: "image", Path: "fixture", MIME: "image/png", Width: 1024, Height: 1024, Params: []byte(`{"seed":42}`)}
	b.StartTimer()

	var readers sync.WaitGroup
	errors := make(chan error, 4)
	if concurrent {
		for range 4 {
			readers.Go(func() {
				for range 100 {
					if _, err := s.ListMedia(ctx, a.ID, math.MaxInt64, 100, false); err != nil {
						errors <- err
						return
					}
				}
			})
		}
	}
	for range 100 {
		tx, err := s.write.BeginTx(ctx, nil)
		if err != nil {
			b.Fatal(err)
		}
		for range 100 {
			if err := insertMedia(ctx, tx, &m); err != nil {
				tx.Rollback()
				b.Fatal(err)
			}
		}
		if err := tx.Commit(); err != nil {
			b.Fatal(err)
		}
	}
	list, err := s.ListMedia(ctx, a.ID, math.MaxInt64, 10_000, false)
	readers.Wait()
	close(errors)
	b.StopTimer()
	if err != nil || len(list) != 10_000 {
		b.Fatal(fmt.Errorf("listed %d rows: %v", len(list), err))
	}
	for err := range errors {
		b.Fatal(err)
	}
}
