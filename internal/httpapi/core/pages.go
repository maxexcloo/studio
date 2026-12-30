package core

import (
	"errors"
	"math"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
)

// Positive reads an ID an address or cursor gives.
func Positive(value string) (int64, error) {
	n, err := strconv.ParseInt(value, 10, 64)
	if err == nil && n < 1 {
		err = errors.New("expected positive integer")
	}
	return n, err
}

// PageQuery is the place and size of a listing's page.
type PageQuery struct {
	Cursor string `json:"-" query:"cursor"`
	Limit  string `json:"-" query:"limit"`
}

// Before is the ID the page's items come before, with its size.
func (q PageQuery) Before() (id int64, limit int, err error) {
	id = math.MaxInt64
	if q.Cursor != "" {
		if id, err = Positive(q.Cursor); err != nil {
			return 0, 0, plugin.ToolError{Message: "Invalid cursor"}
		}
	}
	limit, err = q.Size()
	return id, limit, err
}

// Size is how many items the page holds, 50 unless it says.
func (q PageQuery) Size() (int, error) {
	if q.Limit == "" {
		return 50, nil
	}
	n, err := Positive(q.Limit)
	if err != nil || n > 100 {
		return 0, plugin.ToolError{Message: "Limit must be between 1 and 100"}
	}
	return int(n), nil
}

// Page is a page of a list, and the cursor of the next while there is more.
type Page[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
}

// PageOf is a page of items read one past its limit.
func PageOf[T any](items []T, limit int, key func(T) int64) Page[T] {
	if len(items) <= limit {
		return Page[T]{Items: items}
	}
	return Page[T]{Items: items[:limit], NextCursor: strconv.FormatInt(key(items[limit-1]), 10)}
}
