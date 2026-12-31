package testsqlite

import (
	"context"
	"database/sql/driver"
	"errors"
	"strings"
)

// ErrCut is what a read CutShort stops fails with.
var ErrCut = errors.New("the disk went away")

// cutting opens the database at path for CutShort.
type cutting struct{ path, text string }

func (c cutting) Connect(context.Context) (driver.Conn, error) {
	conn, err := registered.Open(c.path)
	if err != nil {
		return nil, err
	}
	return cutConnection{conn.(sqliteConn), c.text}, nil
}

func (cutting) Driver() driver.Driver { return registered }

type cutConnection struct {
	sqliteConn
	text string
}

func (c cutConnection) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	rows, err := c.sqliteConn.QueryContext(ctx, query, args)
	if err != nil || !strings.Contains(query, c.text) {
		return rows, err
	}
	return &cutRows{Rows: rows}, nil
}

type cutRows struct {
	driver.Rows
	begun bool
}

func (r *cutRows) Next(row []driver.Value) error {
	if r.begun {
		return ErrCut
	}
	r.begun = true
	return r.Rows.Next(row)
}
