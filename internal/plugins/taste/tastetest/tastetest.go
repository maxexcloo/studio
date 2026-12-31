// Package tastetest makes what the tests of Taste's parts share: an account in a store with Taste's tables, work
// it judged, and models that answer without one.
package tastetest

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/migrations"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

var newStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	if err := library.Migrate(ctx, db); err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "taste", migrations.Files)
})

// New is an account in a store with Taste's tables, and the services a part is made from.
func New(t testing.TB) (plugin.Services, accounts.Account) {
	t.Helper()
	db := newStore(t)
	a, err := db.Accounts.Account(t.Context(), "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	return plugin.Services{Store: db, Enabled: func(string) bool { return true }, Publish: func(int64, string, any) error { return nil }}, a
}

func Write(t *testing.T, db *store.Store, do func(*sql.Tx) error) {
	t.Helper()
	if err := db.Write(t.Context(), do); err != nil {
		t.Fatal(err)
	}
}

// Answered is a writer's reply to a call for ideas, or for one idea's prompt.
func Answered(messages []radiance.ChatMessage) string {
	if reply, ok := ideastest.Reply(messages[0].Content); ok {
		return reply
	}
	_, idea, _ := strings.Cut(messages[1].Content, "The idea: ")
	return `{"label":"Potter","brief":"In a barn","prompt":"Warm light, ` + idea + `"}`
}

// SceneEmbedder tells texts apart by the scene they name, each with a little of its own.
type SceneEmbedder struct {
	Down  bool
	Calls int
}

func (e *SceneEmbedder) Embed(_ context.Context, _ string, inputs []string) ([][]float64, error) {
	if e.Down {
		return nil, errors.New("not loaded")
	}
	e.Calls++
	out := make([][]float64, len(inputs))
	for i, text := range inputs {
		out[i] = make([]float64, 5)
		for n, scene := range []string{"harbor", "desk", "meadow", "kitchen"} {
			if strings.Contains(text, scene) {
				out[i][n] = 1
			}
		}
		out[i][4] = float64(len(text)%7) / 20
	}
	return out, nil
}

// JudgedNow is JudgedMedia dated now, as Taste reads only recent dislikes.
func JudgedNow(t *testing.T, db *store.Store, account int64, prompt string, liked, disliked int) {
	t.Helper()
	JudgedMedia(t, db, account, prompt, liked, disliked)
	Write(t, db, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE media SET created_at=? WHERE created_at=0", time.Now().UnixMilli())
		return err
	})
}

// JudgedMedia adds results of one prompt, so many of them liked and so many disliked.
func JudgedMedia(t *testing.T, db *store.Store, account int64, prompt string, liked, disliked int) {
	t.Helper()
	Write(t, db, func(tx *sql.Tx) error {
		for i := range liked + disliked {
			verdict := "star"
			if i >= liked {
				verdict = "hide"
			}
			if _, err := tx.ExecContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'composer',?)`, account, prompt, verdict); err != nil {
				return err
			}
		}
		return nil
	})
}
