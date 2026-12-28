package plugin

import (
	"strconv"
	"testing"
)

func TestLikedPagesFollowOnThoughItsLastItemIsUnliked(t *testing.T) {
	type like struct {
		at int64
		id int
	}
	at := func(l like) (int64, string) { return l.at, strconv.Itoa(l.id) }
	var all []like
	for i := range likedPage + 3 {
		// Two likes share each time.
		all = append(all, like{int64(1000 - i/2), i})
	}
	first, next, err := LikedPage(all, "", at)
	if err != nil || len(first) != likedPage || next == "" {
		t.Fatalf("first page = %d items, %q (%v)", len(first), next, err)
	}
	rest, end, err := LikedPage(all, next, at)
	if err != nil || len(rest) != 3 || rest[0].id != likedPage || end != "" {
		t.Fatalf("next page = %+v, %q (%v)", rest, end, err)
	}
	// Everything on the first page unliked, the next starts where it left off.
	if rest, _, err = LikedPage(all[likedPage:], next, at); err != nil || len(rest) != 3 {
		t.Fatalf("next page after unliking = %+v (%v)", rest, err)
	}
	if rest, _, err = LikedPage(all[:1], next, at); err != nil || len(rest) != 0 {
		t.Fatalf("page past the end = %+v (%v)", rest, err)
	}
	if _, _, err = LikedPage(all, "elsewhere", at); err == nil {
		t.Fatal("a cursor of another list was taken")
	}
}
