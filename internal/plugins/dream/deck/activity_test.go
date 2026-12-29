package deck

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// A caption tag's rate counts the liked of its liked and passed results; accepted ones count for neither.
func TestLikeRatesListTagsByLikes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, choice := range []string{"like", "like", "pass", "keep"} {
			tags := `["lantern","fog"]`
			if i == 0 {
				tags = `["lantern"]`
			}
			var card, media int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,tags)
				VALUES (?,'image','x',1,1,0,'image/png','a lantern','m',0,?) RETURNING id`, a.ID, tags).Scan(&media); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at)
				VALUES (?,'single','image','decided','a lantern','x',0,?) RETURNING id`, a.ID, i).Scan(&card); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	plugin.Handle((New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})).LikeRates).Serve(w, httptest.NewRequest(http.MethodGet, "/", nil), a)
	var out struct {
		Tags  []wire.LikeRate
		Alike wire.Sameness
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 {
		t.Fatalf("like rates: %d %v %s", w.Code, err, w.Body)
	}
	want := []wire.LikeRate{{Name: "lantern", Liked: 2, Decided: 3}, {Name: "fog", Liked: 1, Decided: 2}}
	if !slices.Equal(out.Tags, want) || len(out.Alike.Likes) != 0 {
		t.Fatalf("tags should list most judged first, by their likes: %+v", out)
	}
}
