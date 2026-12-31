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

// cutting opens the database at path for AfterFirstRow, counting the reads it reaches.
type cutting struct {
	path, text string
	then       func() error
	reached    *atomic.Int32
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
	return &cutRows{Rows: rows, cutting: c.cutting}, nil
}

type cutRows struct {
	driver.Rows
	cutting
	begun bool
	err   error
}

func (r *cutRows) Next(row []driver.Value) error {
	if r.err != nil {
		r.reached.Add(1)
		return r.err
	}
	err := r.Rows.Next(row)
	if !r.begun && err == nil {
		r.begun = true
		if r.err = r.then(); r.err == nil {
			r.reached.Add(1)
		}
	}
	return err
}
