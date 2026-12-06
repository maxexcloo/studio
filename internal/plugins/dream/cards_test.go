package dream

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
)

func TestComparisonsStayOutOfTheFeed(t *testing.T) {
	ctx := t.Context()
	db, a := dreamStore(t)
	var comparison int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		comparison = comparisonCard(t, tx, a.ID, "ready", `{}`, 0, nil)
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
			VALUES (?,'single','image','ready','reef','x',0,'explore')`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Services: plugin.Services{Store: db}}
	read := func(handler func(*httptest.ResponseRecorder)) []string {
		w := httptest.NewRecorder()
		handler(w)
		var page cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatal(w.Body.String())
		}
		var out []string
		for _, c := range page.Cards {
			out = append(out, c.Source)
		}
		return out
	}
	feed := read(func(w *httptest.ResponseRecorder) {
		s.cards(w, httptest.NewRequestWithContext(ctx, "GET", "/cards", nil), a)
	})
	queue := read(func(w *httptest.ResponseRecorder) {
		s.comparisons(w, httptest.NewRequestWithContext(ctx, "GET", "/comparisons", nil), a)
	})
	if !slices.Equal(feed, []string{"explore"}) || !slices.Equal(queue, []string{"comparison"}) {
		t.Fatalf("the feed should hold generations and the queue comparison %d: %v, %v", comparison, feed, queue)
	}
}
