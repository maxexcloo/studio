package dream

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// With Draft First, pictures animate on a quick model a fuller one could remake, and a liked draft is
// remade once, ahead of its turn.
func TestDraftFirstRemakesALikedDraftOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	b := builder{ctx: ctx, account: a, kind: "video", provider: store.ProviderRadiance, models: []string{"quick", "full", "words"},
		names: map[string]string{"full": "Full"}, settings: personal{DraftFirst: true}, kindCount: 1,
		shapes: map[string]shape{"quick": {rank: 0, width: 832, height: 480, distilled: true}, "full": {rank: 2, width: 832, height: 480},
			"words": {rank: 2, width: 832, height: 480}}}
	b.cards = map[string]queue.Capabilities{}
	for _, model := range []string{"quick", "full"} {
		card := queue.Capabilities{}
		card.StartFrame = true
		b.cards[model] = card
	}
	if got := b.drafts(b.models); !slices.Equal(got, []string{"quick"}) {
		t.Fatalf("drafts run on %v", got)
	}
	if got := b.drafts([]string{"quick", "words"}); len(got) != 2 {
		t.Fatalf("without a fuller model that starts from a picture, any may run: %v", got)
	}
	var clip int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, query := range []string{
			`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,1,'image','p.png',1,1,0,'image/png','a pier','m',0)`,
			`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,1,'video','quick','{}','done',0,0)`,
			`INSERT INTO job_references(job_id,position,media_id,role) VALUES (1,0,1,'start')`,
			`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id) VALUES (2,1,'video','c.mp4',832,480,5,'video/mp4','waves at a pier','quick',0,1)`,
			`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source) VALUES (1,1,'single','video','decided','p','r',0,'animate')`,
			`INSERT INTO dream_members(card_id,media_id,choice) VALUES (1,2,'like')`,
		} {
			if _, err := tx.ExecContext(ctx, query); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, "UPDATE dream_cards SET decided_at=?", time.Now().UnixMilli())
		clip = 2
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	remaster := func() (c card) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			b.tx, b.draft = tx, &writing{}
			c, err = b.remaster()
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return c
	}
	if c := remaster(); c.SourceID == nil || *c.SourceID != clip || c.Reason != "Remastering a clip you liked on Full" {
		t.Fatalf("a liked draft should be remade at once: %+v", c)
	}
	b.settings.DraftFirst = false
	if c := remaster(); c.SourceID != nil {
		t.Fatalf("without Draft First a remaster waits for its turn: %+v", c)
	}
	b.settings.DraftFirst = true
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,source_id) VALUES (1,'single','video','pending','p','r',0,'remaster',2)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if c := remaster(); c.SourceID != nil {
		t.Fatalf("a draft was remade twice: %+v", c)
	}
}

func TestUnseenVideosLendTheirLimitToImages(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		image, video  quota
		waiting, want int
	}{
		"few waiting":           {quota{Limit: 200}, quota{Limit: 100}, 40, 0},
		"half way":              {quota{Limit: 200}, quota{Limit: 100}, 70, 37},
		"many waiting":          {quota{Limit: 200}, quota{Limit: 100}, 500, 75},
		"only what is left":     {quota{Limit: 200}, quota{Limit: 100, Used: 90}, 500, 10},
		"keeps what images had": {quota{Limit: 200, Used: 230}, quota{Limit: 100}, 0, 30},
	} {
		if got := lent(c.image, c.video, c.waiting); got != c.want {
			t.Errorf("%s: lent %d, want %d", name, got, c.want)
		}
	}
}
