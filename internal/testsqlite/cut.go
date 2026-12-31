package testsqlite

import (
	"context"
	"database/sql/driver"
	"errors"
	"strings"
	"sync/atomic"
)

// ErrCut is what a read CutShort stops fails with.
var ErrCut = errors.New("the disk went away")

// cutting opens the database at path for CutShort, counting the reads it stops.
type cutting struct {
	path, text string
	cuts       *atomic.Int32
}

func (c cutting) Connect(context.Context) (driver.Conn, error) {
	conn, err := registered.Open(c.path)
	if err != nil {
		return nil, err
	}
	return cutConnection{conn.(sqliteConn), c}, nil
}

func (cutting) Driver() driver.Driver { return registered }

type cutConnection struct {
	sqliteConn
	cutting
}

func (c cutConnection) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	rows, err := c.sqliteConn.QueryContext(ctx, query, args)
	if err != nil || !strings.Contains(query, c.text) {
		return rows, err
	}
	return &cutRows{Rows: rows, cuts: c.cuts}, nil
}

type cutRows struct {
	driver.Rows
	cuts  *atomic.Int32
	begun bool
}

func (r *cutRows) Next(row []driver.Value) error {
	if r.begun {
		r.cuts.Add(1)
		return ErrCut
	}
	r.begun = true
	return r.Rows.Next(row)
}
