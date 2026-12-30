package deck

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Morning Picks leads with what looks like the likes, without near-duplicates, keeps its picks as
// they are judged, marks nothing and is empty once nothing new is left.
func TestMorningPicks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	g := gallery.New(db, nil, nil, nil, events.New(), config.Models{Embedding: "e"}, config.Background{Embeddings: true}, nil)
	s := New(&core.Service{Services: plugin.Services{Store: db, Core: dreamtest.Tasted(db, nil), Gallery: g, Enabled: func(string) bool { return false }, Radiance: radiance.New("", "")}})
	now := time.Now().UnixMilli()
	n := 0
	add := func(tx *sql.Tx, status, choice, verdict, model string, made int64, vector []float32) int64 {
		t.Helper()
		n++
		var job, media, card int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,started_at,updated_at,origin)
			VALUES (?,'image',?,'{}','done',?,?,?,'dream') RETURNING id`, a.ID, model, made, made-60_000, made).Scan(&job); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,hidden,tags)
			VALUES (?,?,'image',?,1,1,0,'image/png','x',?,?,?,?,?) RETURNING id`, a.ID, job, fmt.Sprint(n), model, made, verdict, status == "ready",
			map[bool]string{true: `["lantern"]`, false: `[]`}[choice == "like"]).Scan(&media); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at)
			VALUES (?,'single','image',?,?,'x',?,?) RETURNING id`, a.ID, status, fmt.Sprint("idea ", n), made, made).Scan(&card); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
			t.Fatal(err)
		}
		if choice != "" {
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_vectors(media_id,account_id,model,vector) VALUES (?,?,'e',?)", media, a.ID, items.EncodeVector(vector)); err != nil {
			t.Fatal(err)
		}
		return card
	}
	read := func() wire.Morning {
		t.Helper()
		out, err := s.Morning(ctx, a, plugin.None{})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	ids := func(m wire.Morning) (out []int64) {
		for _, c := range m.Cards {
			out = append(out, c.ID)
		}
		return out
	}
	write := func(fn func(tx *sql.Tx)) {
		t.Helper()
		if err := db.Write(ctx, func(tx *sql.Tx) error { fn(tx); return nil }); err != nil {
			t.Fatal(err)
		}
	}
	write(func(tx *sql.Tx) {
		for range 10 {
			add(tx, "decided", "like", "star", "good", now-1000, []float32{1, 0, 0})
			add(tx, "decided", "pass", "hide", "poor", now-1000, []float32{0, 1, 0})
		}
		add(tx, "ready", "", "neutral", "good", now-7*24*3600_000, []float32{1, 0, 0})
	})
	if m := read(); len(m.Cards)+len(m.Learnt)+len(m.Unliked) != 0 || m.BuiltAt != 0 {
		t.Fatalf("nothing new was made, so nothing should show: %+v", m)
	}
	var far, near, twin, middle int64
	write(func(tx *sql.Tx) {
		near = add(tx, "ready", "", "neutral", "good", now-900, []float32{1, 0, 0})
		twin = add(tx, "ready", "", "neutral", "good", now-800, []float32{.999, 0, .045})
		middle = add(tx, "ready", "", "neutral", "good", now-700, []float32{0, 0, 1})
		far = add(tx, "ready", "", "neutral", "good", now-600, []float32{0, 1, 0})
	})
	s.Gallery = gallery.New(db, nil, nil, nil, events.New(), config.Models{Embedding: "e"}, config.Background{Embeddings: true}, nil)
	m := read()
	if got := ids(m); !slices.Equal(got, []int64{near, middle, far}) {
		t.Fatalf("want best first without the near-duplicate %d: %v, not %v", twin, []int64{near, middle, far}, got)
	}
	if !slices.ContainsFunc(m.Learnt, func(l wire.Lesson) bool {
		return l == wire.Lesson{Kind: "tag", Name: "lantern", Liked: 10, Decided: 10}
	}) {
		t.Errorf("the day's likes should teach their tag: %+v", m.Learnt)
	}
	if len(m.Unliked) != 1 || m.Unliked[0].Model != "poor" || m.Unliked[0].Results != 10 || m.Unliked[0].TookMS != 600_000 {
		t.Errorf("only the model without a like should show, with its time: %+v", m.Unliked)
	}
	var marked int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(*) FROM media m JOIN dream_cards c ON c.status='ready' JOIN dream_jobs d ON d.card_id=c.id AND d.job_id=m.job_id
			WHERE m.viewed_at IS NOT NULL OR m.verdict!='neutral' OR NOT m.hidden`).Scan(&marked)
	}); err != nil || marked != 0 {
		t.Errorf("opening it should mark and rate nothing: %d %v", marked, err)
	}
	write(func(tx *sql.Tx) {
		add(tx, "ready", "", "neutral", "good", now-500, []float32{1, 0, 0})
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='decided',decided_at=? WHERE id=?", now, near); err != nil {
			t.Fatal(err)
		}
	})
	if again := read(); again.BuiltAt != m.BuiltAt || !slices.Equal(ids(again), []int64{middle, far}) {
		t.Errorf("a judged pick should leave without another taking its place: %v", ids(again))
	}
	write(func(tx *sql.Tx) {
		if _, err := tx.ExecContext(ctx, "UPDATE dream_mornings SET built_at=built_at-3*24*3600000"); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='withdrawn' WHERE status='ready'"); err != nil {
			t.Fatal(err)
		}
	})
	if last := read(); len(last.Cards)+len(last.Learnt)+len(last.Unliked) != 0 {
		t.Errorf("a morning after nothing new should be empty: %+v", last)
	}
}
