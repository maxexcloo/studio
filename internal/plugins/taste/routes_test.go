package taste

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestLearntCountsEachRatedResultOnce(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	sub, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", sub); err != nil {
		t.Fatal(err)
	}
	a, err := db.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		var media int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','A lighthouse at dusk','a',0,'star') RETURNING id`, a.ID).Scan(&media); err != nil {
			return err
		}
		_, err := RecordDream(ctx, tx, a.ID, map[int64]float64{media: 1})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, learnt: map[int64]learnt{}}
	out, err := s.explanation(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if out.Samples != 1 {
		t.Errorf("a starred result also rated in Dream should count once: %d", out.Samples)
	}
}
