package items_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestRatedEnoughNeedsBoth(t *testing.T) {
	t.Parallel()
	s, account := testsqlite.OpenOwned(t)
	n := 0
	add := func(verdict string, hidden bool) {
		t.Helper()
		n++
		if _, err := s.WriteDB.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,embedded,hidden)
			VALUES (?,'image',?,1,1,0,'image/png','','',1,?,1,?)`, account, fmt.Sprint(n), verdict, hidden); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want bool) {
		t.Helper()
		if got, err := s.Items.RatedEnough(t.Context(), account, 2); err != nil || got != want {
			t.Fatalf("after %d items got %v %v, want %v", n, got, err, want)
		}
	}
	check(false)
	add("star", false)
	add("star", false)
	add("star", false)
	add("neutral", false)
	add("hide", false)
	add("hide", true)
	check(false)
	add("hide", false)
	check(true)
}
