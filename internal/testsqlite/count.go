// Package testsqlite instruments the SQLite driver for tests and local measurements.
package testsqlite

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/store"
	"modernc.org/sqlite"
)

var registrations atomic.Uint64

type Counts struct {
	Queries atomic.Uint64
	Execs   atomic.Uint64
}

func Open(ctx context.Context, path string, counts *Counts) (*store.Store, error) {
	name := fmt.Sprintf("studio-test-sqlite-%d", registrations.Add(1))
	sql.Register(name, countingDriver{counts})
	return store.OpenWithDriver(ctx, path, name)
}

type countingDriver struct{ counts *Counts }

type sqliteConn interface {
	driver.Conn
	driver.ConnBeginTx
	driver.ConnPrepareContext
	driver.QueryerContext
	driver.ExecerContext
	driver.SessionResetter
	driver.Validator
}

type connection struct {
	sqliteConn
	counts *Counts
}

func (d countingDriver) Open(dsn string) (driver.Conn, error) {
	conn, err := (&sqlite.Driver{}).Open(dsn)
	if err != nil {
		return nil, err
	}
	return connection{conn.(sqliteConn), d.counts}, nil
}

func (c connection) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.counts.Queries.Add(1)
	return c.sqliteConn.QueryContext(ctx, query, args)
}

func (c connection) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	c.counts.Execs.Add(1)
	return c.sqliteConn.ExecContext(ctx, query, args)
}
