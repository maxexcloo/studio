package plugin

import (
	"slices"
	"strconv"
	"strings"
)

// likedPage is the most liked items a tool lists at once.
const likedPage = 50

// LikedPage is a page of what an account likes, listed newest first, after the item the cursor
// names, and the cursor of the next page, empty on the last. `at` gives when an item was liked and a
// key no other has. A cursor whose item has since been unliked carries on from its time.
func LikedPage[T any](items []T, cursor string, at func(T) (int64, string)) ([]T, string, error) {
	if cursor != "" {
		stamp, key, _ := strings.Cut(cursor, ":")
		time, err := strconv.ParseInt(stamp, 10, 64)
		if err != nil {
			return nil, "", ToolError{Message: "Give the cursor of the previous page"}
		}
		from := slices.IndexFunc(items, func(item T) bool {
			liked, name := at(item)
			return liked == time && name == key
		}) + 1
		if from == 0 {
			from = slices.IndexFunc(items, func(item T) bool {
				liked, _ := at(item)
				return liked <= time
			})
		}
		if from < 0 {
			from = len(items)
		}
		items = items[from:]
	}
	if len(items) <= likedPage {
		return items, "", nil
	}
	items = items[:likedPage]
	last, key := at(items[likedPage-1])
	return items, strconv.FormatInt(last, 10) + ":" + key, nil
}
