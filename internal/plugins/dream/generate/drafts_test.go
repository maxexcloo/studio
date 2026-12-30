package generate

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// With Draft First, pictures animate on a quick model a fuller one could remake, and a liked draft is
// remade once, ahead of its turn.
func TestDraftFirstRemakesALikedDraftOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	b := builder{ctx: ctx, account: a, kind: "video", provider: provenance.ProviderRadiance, models: []string{"quick", "full", "words"},
		names: map[string]string{"full": "Full"}, settings: wire.Personal{DraftFirst: true}, kindCount: 1,
		shapes: map[string]requests.Shape{"quick": {Rank: 0, Width: 832, Height: 480, Quick: true}, "full": {Rank: 2, Width: 832, Height: 480},
			"words": {Rank: 2, Width: 832, Height: 480}}}
	b.cards = map[string]capability.Set{}
	for _, model := range []string{"quick", "full"} {
		card := capability.Set{}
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
	remaster := func() (c wire.Card) {
		t.Helper()
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			b.tx, b.draft = tx, &writer.Writing{}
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

// A quick clip Draft First won't remake is continued to Target Length, and one it will isn't.
func TestDraftFirstContinuesTheClipsItWontRemake(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		choice  string
		picture bool
		width   int
		remade  bool
	}{
		"kept":                    {"keep", true, 832, false},
		"liked, from no picture":  {"like", false, 832, false},
		"liked, already larger":   {"like", true, 1280, false},
		"liked, from one picture": {"like", true, 832, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, a := dreamtest.DreamStore(t)
			var start capability.Set
			start.StartFrame = true
			b := builder{ctx: ctx, account: a, kind: "video", provider: provenance.ProviderRadiance, models: []string{"quick", "full"}, kindCount: 1,
				settings: wire.Personal{DraftFirst: true, TargetLength: core.AutoLength}, cards: map[string]capability.Set{"quick": start, "full": start},
				shapes: map[string]requests.Shape{"quick": {Width: 832, Height: 480, Quick: true}, "full": {Rank: 2, Width: 832, Height: 480}}}
			exec := func(query string, args ...any) {
				t.Helper()
				if err := db.Write(ctx, func(tx *sql.Tx) error {
					_, err := tx.ExecContext(ctx, query, args...)
					return err
				}); err != nil {
					t.Fatal(err)
				}
			}
			exec(`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,1,'image','p.png',1,1,0,'image/png','a pier','m',0)`)
			exec(`INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,1,'video','quick','{}','done',0,0)`)
			exec(`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id) VALUES (2,1,'video','c.mp4',?,480,5,'video/mp4','waves at a pier','quick',0,1)`, c.width)
			exec(`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,decided_at) VALUES (1,1,'single','video','decided','p','r',0,'animate',?)`, time.Now().UnixMilli())
			exec(`INSERT INTO dream_members(card_id,media_id,choice) VALUES (1,2,?)`, c.choice)
			if c.picture {
				exec(`INSERT INTO job_references(job_id,position,media_id,role) VALUES (1,0,1,'start')`)
			}
			check := func(when string, remade, continued bool) {
				t.Helper()
				var again, on wire.Card
				if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
					b.tx, b.draft = tx, &writer.Writing{}
					if on, err = b.continuation(); err != nil {
						return err
					}
					again, err = b.remaster()
					return err
				}); err != nil {
					t.Fatal(err)
				}
				if (again.SourceID != nil) != remade || (on.SourceID != nil) != continued {
					t.Errorf("%s: remade %t, continued %t", when, again.SourceID != nil, on.SourceID != nil)
				}
			}
			check("at first", c.remade, !c.remade)
			if c.remade {
				exec(`INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,source_id) VALUES (1,'single','video','pending','p','r',0,'remaster',2)`)
				check("while its remake waits", false, false)
				exec("UPDATE dream_cards SET status='failed' WHERE source='remaster'")
				check("once its remake failed", false, true)
			}
		})
	}
}
