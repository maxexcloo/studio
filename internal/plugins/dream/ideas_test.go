package dream

import (
	"database/sql"
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store"
)

func TestChangesEditOnAnEditingModelOrRecreateWithTheSeed(t *testing.T) {
	ctx := t.Context()
	db, a := dreamStore(t)
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	var source int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,settings)
			VALUES (?,'image','x',1,1,0,'image/png','a lantern in fog','maker',0,'star','{"seed":42,"size":"832x1216"}') RETURNING id`, a.ID).Scan(&source)
	}); err != nil {
		t.Fatal(err)
	}
	change := func(models, editors []string) (card, inputs, writing) {
		t.Helper()
		var c card
		var draft writing
		err := db.Read(ctx, func(tx *sql.Tx) error {
			b := builder{s: &service{Store: db}, tx: tx, ctx: ctx, account: a, kind: "image", provider: store.ProviderRadiance,
				models: models, editors: editors, steering: taste.Steering{On: true}, draft: &draft, rng: seeded()}
			var err error
			c, err = b.change()
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		return c, in, draft
	}
	c, in, draft := change([]string{"maker", "editor"}, []string{"editor"})
	if c.Source != "change" || in.Mode != "edit" || in.Model != "editor" || !slices.Equal(in.References, []int64{source}) ||
		in.Params["size"] != "832x1216" || draft.change == "" || draft.source != "a lantern in fog" {
		t.Fatalf("a change should edit the kept image on the editing model: %+v %+v %+v", c, in, draft)
	}
	c, in, _ = change([]string{"maker"}, nil)
	if in.Mode != "recreate" || in.Model != "maker" || len(in.References) != 0 || in.Params["seed"] != 42.0 {
		t.Fatalf("without an editing model, a change should recreate the image on its model with its seed: %+v %+v", c, in)
	}
	if c, _, _ = change([]string{"other"}, nil); c.Prompt != "" {
		t.Fatalf("a change needs an editing model or the image's own: %+v", c)
	}
}

func TestNewIdeasVaryTheirShapeWithinTaste(t *testing.T) {
	b := builder{kind: "image", provider: store.ProviderRadiance, rng: seeded(), shapes: map[string]shape{"m": {width: 1024, height: 1024}},
		steering: taste.Steering{On: true, Never: taste.Side{Refs: []taste.Ref{{Kind: "shapes", ID: "1.5", Never: true}}}}}
	seen := map[string]bool{}
	for range 50 {
		seen[b.aspect("m")] = true
	}
	if !seen[""] || !seen["832x1248"] || len(seen) != 2 {
		t.Fatalf("new ideas should keep the model's shape or go portrait, never landscape: %v", seen)
	}
	b.provider = store.ProviderCloud
	if got := b.aspect("m"); got != "" {
		t.Fatalf("cloud ideas keep their own shape: %q", got)
	}
}
