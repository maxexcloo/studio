package generate

import (
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestWriterHistoryKeepsRecentIdeasAndWhatWasPassedOn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	w := writer.Writing{Project: &wire.Project{ID: 1}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, title := range []string{"Harbour", "Clown", "Harbour", "Pier", "Market", "Bridge", "Kite", "Glitch", "Echo", "Twin"} {
			var card, job, media int64
			// Not My Taste and plain dislikes (skip) steer the writer away, as does a recent Too Similar;
			// glitches say nothing of taste.
			reason := map[string]string{"Clown": "taste", "Kite": "skip", "Glitch": "glitch", "Echo": "similar", "Twin": "similar"}[title]
			decided := int64(i)
			if title == "Twin" {
				decided = time.Now().UnixMilli()
			}
			// A More Like This idea is as recent as any other.
			source := "explore"
			if title == "Pier" {
				source = "steer"
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,source,pass_reason,inputs)
				VALUES (?,'single','image','decided',?,'fixture',0,?,?,?,json_object('title',?)) RETURNING id`, a.ID, "idea "+title, decided, source, reason, title).Scan(&card); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,title,caption,tags)
				VALUES (?,'image','x',1,1,0,'image/png','p','m',0,?,?,?,'["Fog"]') RETURNING id`, a.ID, job, title, "A "+title+" at dusk").Scan(&media); err != nil {
				return err
			}
			choice := "keep"
			if reason != "" {
				choice = "pass"
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, media, choice); err != nil {
				return err
			}
		}
		return builder{tx: tx, ctx: ctx, account: a}.history(&w)
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(w.Disliked, ",") != "Twin,Kite,Clown" || len(w.Recent) != 9 || w.Recent[0] != "idea Twin" {
		t.Errorf("history should hold the latest ideas, each once, and those passed on: %v, %v", w.Recent, w.Disliked)
	}
}

func TestWriterBriefTakesTheLatestChatNotes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var w writer.Writing
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "CREATE TABLE taste_notes(id INTEGER PRIMARY KEY, account_id INTEGER, text TEXT, created_at INTEGER)"); err != nil {
			return err
		}
		for _, text := range []string{"Loves trams", "No text in images", "More rainy streets"} {
			if _, err := tx.ExecContext(ctx, "INSERT INTO taste_notes(account_id,text,created_at) VALUES (?,?,0)", a.ID, text); err != nil {
				return err
			}
		}
		return builder{s: New(&core.Service{Core: dreamtest.Tasted(db, nil)}), tx: tx, ctx: ctx, account: a, steering: taste.Steering{On: true}}.history(&w)
	})
	if err != nil {
		t.Fatal(err)
	}
	user := w.Fresh(accounts.Account{}, "").Messages("")[1].Content
	if !strings.Contains(user, "- More rainy streets\n- No text in images") || strings.Contains(user, "Loves trams") {
		t.Errorf("the brief should carry the latest 2 notes: %s", user)
	}
}

func TestWriteClipResetsLongSecondsOnFallback(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	// Fallback when WriteClip fails must reset long rolling-window seconds to single-window default.
	services, a, _ := dreamtest.FakeChat(t, "resident", "not json", "still not json")
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	longCard := map[string]capability.Set{"h3": {Kind: "video", Audio: true, Length: &capability.VideoLength{MinFrames: 49, MaxFrames: 241, MaxLongFrames: 1200, FrameStep: 8, FPS: 24}}}
	c := wire.Card{Kind: "video", Source: "animate", Prompt: "a lantern sways", Inputs: json.RawMessage(`{"model":"h3","params":{"seconds":"30"}}`)}
	if s.writer.WriteClip(ctx, a, &c, longCard, 8, "off") == nil {
		t.Fatal("writeClip should report false when the writer fails")
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params["seconds"] != "8" {
		t.Fatalf("failed writeClip must reset long seconds to single-window default, got %v", in.Params["seconds"])
	}
}

func TestDreamRespectsDislikesInClipsProblemsAndUsable(t *testing.T) {
	t.Parallel()
	ctx := t.Context()

	// writing.problem rejects soft dislikes unless the project brief asks for them.
	w := writer.Writing{Avoided: []string{"low angle"}}
	if got := w.Fresh(accounts.Account{}, "").Problem("A low-angle shot of a cyclist."); !strings.Contains(got, `"low angle"`) {
		t.Errorf("problem should reject soft-disliked phrase, got %q", got)
	}
	w.Project = &wire.Project{Brief: wire.Brief{Description: "Low angle street photography"}}
	if got := w.Fresh(accounts.Account{}, "").Problem("A low-angle shot of a cyclist."); got != "" {
		t.Errorf("project brief asking for a soft-disliked phrase should be allowed, got %q", got)
	}

	// usable filters Never unconditionally, skips soft dislikes when clean bases exist,
	// and falls back to soft-disliked bases rather than starving.
	steering := taste.Steering{
		On:       true,
		Never:    taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats", Never: true}}},
		Dislikes: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "low angle"}}},
	}
	b := builder{steering: steering}
	mixed := b.usable([]learn.Base{
		{ID: 1, Prompt: "A sailor in a hat"},
		{ID: 2, Prompt: "A low-angle view of a pier"},
		{ID: 3, Prompt: "A lantern on a quiet pier"},
	})
	if len(mixed) != 1 || mixed[0].ID != 3 {
		t.Fatalf("usable should prefer non-disliked bases: %+v", mixed)
	}
	onlyDisliked := b.usable([]learn.Base{
		{ID: 1, Prompt: "A sailor in a hat"},
		{ID: 2, Prompt: "A low-angle view of a pier"},
	})
	if len(onlyDisliked) != 1 || onlyDisliked[0].ID != 2 {
		t.Fatalf("usable should fall back to soft-disliked bases rather than starving (never to Never): %+v", onlyDisliked)
	}

	finish := func(s *Service, a accounts.Account, c *wire.Card) {
		t.Helper()
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			builder{s: s, tx: tx, ctx: ctx, account: a, kind: "video", steering: steering, rng: dreamtest.Seeded()}.finish(c)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	// builder.finish carries Taste lines and soft dislikes to WriteClip, which passes brief.Taste
	// and rewrites when a clip mentions a soft-disliked phrase.
	dislikedReply := dreamtest.Written("integrated_multimodal_description: [Shot 1] Live-action, a low-angle shot of the woman shown in <Picture 1> walking past.\n\noverall_soundscape: Footsteps.\n\nnon_diegetic_music: N/A")
	services, a, sent := dreamtest.FakeChat(t, "resident", dislikedReply, dreamtest.H3Reply)
	s := New(&core.Service{Services: services})
	if err := library.Migrate(ctx, s.Store); err != nil {
		t.Fatal(err)
	}
	c := wire.Card{Source: "explore", Prompt: "A woman runs along a boardwalk.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	finish(s, a, &c)
	s.writer.WriteClip(ctx, a, &c, map[string]capability.Set{"h3": {Kind: "video", Audio: true}}, 8, "sometimes")
	if len(*sent) != 2 || !strings.Contains((*sent)[0], "Less of: low angle") || !strings.Contains((*sent)[1], `\"low angle\"`) || !strings.Contains((*sent)[1], "which their taste dislikes") || c.Prompt != dreamtest.H3Prompt {
		t.Fatalf("writeClip should pass Taste and rewrite on soft dislikes: %d chats, prompt=%q, sent=%v", len(*sent), c.Prompt, *sent)
	}

	// Soft dislikes already established by the source/brief are allowed in WriteClip.
	services2, a2, sent2 := dreamtest.FakeChat(t, "resident", dislikedReply)
	s2 := New(&core.Service{Services: services2})
	if err := library.Migrate(ctx, s2.Store); err != nil {
		t.Fatal(err)
	}
	c2 := wire.Card{Source: "explore", Prompt: "A low-angle view of a woman on a boardwalk.", Inputs: json.RawMessage(`{"model":"h3"}`)}
	finish(s2, a2, &c2)
	if s2.writer.WriteClip(ctx, a2, &c2, map[string]capability.Set{"h3": {Kind: "video", Audio: true}}, 8, "sometimes") != nil || len(*sent2) != 1 {
		t.Fatalf("writeClip should allow soft dislikes already in the source prompt: chats=%d", len(*sent2))
	}

	// Complete preserves H3 sections even with a single newline before overall_soundscape:.
	always := taste.Steering{Always: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "35mm film grain", Always: true}}}}
	singleNL := "integrated_multimodal_description: [Shot 1] She walks.\noverall_soundscape: Footsteps.\nnon_diegetic_music: N/A"
	if got := always.Complete(singleNL); !strings.HasSuffix(got, "non_diegetic_music: N/A") || !strings.Contains(strings.Split(got, "overall_soundscape:")[0], "35mm film grain") {
		t.Fatalf("Complete corrupted single-newline H3 sections:\n%s", got)
	}

	// WriteRemasterPrompt adapts an H3 prompt leaving H3 even when the source model is unknown,
	// and rejects leftover H3 markers on non-H3 targets.
	servicesRem, aRem, sentRem := dreamtest.FakeChat(t, "resident",
		dreamtest.Written(dreamtest.H3Prompt),
		dreamtest.Written("She strides along the wet boardwalk as waves break below and gulls call overhead."))
	sRem := New(&core.Service{Services: servicesRem})
	if err := library.Migrate(ctx, sRem.Store); err != nil {
		t.Fatal(err)
	}
	rem := wire.Card{Kind: "video", Source: "remaster", Prompt: h3.FirstFrame + "\n\n" + dreamtest.H3Prompt,
		Inputs: json.RawMessage(`{"model":"writer","referenceIds":[1]}`)}
	sRem.writer.WriteRemasterPrompt(ctx, aRem, &rem, "retired-h3", nil)
	if len(*sentRem) != 2 || strings.Contains(rem.Prompt, "integrated_multimodal_description:") || !strings.Contains(rem.Prompt, "wet boardwalk") {
		t.Fatalf("remastering away from H3 should strip H3 markers and retry if kept: chats=%d prompt=%q", len(*sentRem), rem.Prompt)
	}

	// writing.problem rejects prompts that refer back to another prompt.
	if got := (writer.Writing{}).Fresh(accounts.Account{}, "").Problem("The same woman from before walks along the pier."); !strings.Contains(got, "refers to another prompt") {
		t.Errorf("writing.problem should reject RefersBack, got %q", got)
	}
}
