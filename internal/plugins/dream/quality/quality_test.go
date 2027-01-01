package quality

import (
	"bytes"
	"database/sql"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/upkeep"
)

func TestQualityMarksWaitForAnImageOnceAndWeighItsModel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	quality := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Quality: &quality})
	var media int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		var card, job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at)
			VALUES (?,'single','image','ready','reef','x',0) RETURNING id`, a.ID).Scan(&card); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','soft','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,?,'image','x',1024,1024,0,'image/png','a reef at dawn','soft',?) RETURNING id`, a.ID, job, time.Now().UnixMilli()).Scan(&media)
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Startup(ctx); err != nil {
		t.Fatal(err)
	}
	if _, waiting := quality.Waiting[a.ID]; !waiting {
		t.Fatal("an unchecked Dream image should queue its account")
	}
	delete(quality.Waiting, a.ID)
	var items []checked
	if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		if err = saveMarks(ctx, tx, media, wire.Marks{Artefacts: 4, Anatomy: 4, Placement: 3, Lettering: 10, Sharpness: 2, Composition: 6, Adherence: 4}, " legs through the bench ", time.Now()); err != nil {
			return err
		}
		items, err = readChecked(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Startup(ctx); err != nil {
		t.Fatal(err)
	}
	if _, waiting := quality.Waiting[a.ID]; waiting {
		t.Fatal("a checked image should not wait again")
	}
	if len(items) != 1 || items[0].model != "soft" || items[0].Mean() != 5 || items[0].Placement != 3 || items[0].fault != "legs through the bench" || items[0].words != 4 || items[0].pixels != 1024*1024 {
		t.Fatalf("the marks should read back with what made the image: %+v", items)
	}
	// One image says nothing yet; qualityAfter of them well under the middle model leave it a quarter of its weight.
	if kept := qualityWeights(items); len(kept) != 0 {
		t.Fatalf("too few checked images should not weigh a model: %v", kept)
	}
	soft := items[0]
	items = nil
	for range qualityAfter {
		items = append(items, soft, checked{model: "sharp", Marks: wire.Marks{Artefacts: 9, Anatomy: 9, Placement: 9, Lettering: 9, Sharpness: 9, Composition: 9, Adherence: 9}}, checked{model: "fair", Marks: wire.Marks{Artefacts: 8, Anatomy: 8, Placement: 8, Lettering: 8, Sharpness: 8, Composition: 8, Adherence: 8}})
	}
	m := learn.Mix{Judged: map[string]learn.Tally{}, Quality: qualityWeights(items)}
	if poor, fine := m.Weight("soft"), m.Weight("sharp"); poor != fine*qualityFloor {
		t.Fatalf("a poorly marked model should keep %v of its weight: %v against %v", qualityFloor, poor, fine)
	}
	if m.Quality["fair"] != 1 {
		t.Fatalf("the middle model should keep its whole weight: %v", m.Quality)
	}
}

func TestQualityReportNamesTheSettingsThatMarkApart(t *testing.T) {
	t.Parallel()
	var items []checked
	for range findingAfter {
		items = append(items,
			checked{model: "m", Marks: wire.Marks{Artefacts: 9, Anatomy: 9, Placement: 9, Lettering: 9, Sharpness: 9, Composition: 9, Adherence: 9}, pixels: 1024 * 1024, words: 150},
			checked{model: "m", Marks: wire.Marks{Artefacts: 6, Anatomy: 6, Placement: 0, Lettering: 6, Sharpness: 6, Composition: 6, Adherence: 6}, fault: "floating on the sofa", pixels: 1536 * 1536, words: 150, loras: true})
	}
	report := qualityReport(items)
	if len(report) != 1 || report[0].Checked != 2*findingAfter || report[0].Overall != 7.5 {
		t.Fatalf("a model's marks should average: %+v", report)
	}
	if report[0].Placement != 9 || len(report[0].Faults) != 3 || report[0].Faults[0] != "floating on the sofa" {
		t.Fatalf("placement should average over the images marked for it and name their faults: %+v", report[0])
	}
	want := []wire.QualityFinding{{Better: "no-loras", Gap: 3, Of: findingAfter, Others: findingAfter}, {Better: "small", Gap: 3, Of: findingAfter, Others: findingAfter}}
	if got := report[0].Findings; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("findings should name the better side of each split that differs: %+v", got)
	}
}

func TestABadlyPlacedImageIsSetAsideAndMadeOnceMore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, _, sent := dreamtest.FakeChat(t, "resident", `{"prompt":"A woman sitting on the edge of a bench, both feet on the path."}`)
	s := New(&core.Service{Services: services})
	proposals := core.NewScheduler()
	s.Scheduler, s.Proposals, s.Publish = core.NewScheduler(), &proposals, func(int64, string, any) error { return nil }
	// A verdict reads Taste's tables.
	db := dreamtest.NewScreenStore(t)
	a, err := db.Accounts.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	s.Store, s.Core = db, dreamtest.Tasted(db, s.Radiance)
	card := func(parent any) (id int64) {
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,source,parent_card,inputs,created_at)
				VALUES (?,'single','image','ready','A woman on a bench.','x','explore',?,'{"model":"soft"}',0) RETURNING id`, a.ID, parent).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	first := card(nil)
	if err := s.remake(ctx, a.ID, first, "soft", wrong{misplaced: true, where: "her legs pass through the bench"}); err != nil {
		t.Fatal(err)
	}
	var verdict, reason, by string
	var again int64
	var prompt, inputs string
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT verdict,pass_reason,decided_by FROM dream_cards WHERE id=?", first).Scan(&verdict, &reason, &by); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT id,prompt,inputs FROM dream_cards WHERE parent_card=? AND status='pending'", first).Scan(&again, &prompt, &inputs)
	}); err != nil {
		t.Fatal(err)
	}
	if verdict != "dislike" || reason != "glitch" || by != "dream" {
		t.Fatalf("the badly placed card should go to Discards as Dream's glitch: %s %s %s", verdict, reason, by)
	}
	if prompt != "A woman sitting on the edge of a bench, both feet on the path." || inputs != `{"model":"soft"}` {
		t.Fatalf("the remake should carry the fixed prompt and the card's model: %q %s", prompt, inputs)
	}
	if len(*sent) != 1 || !strings.Contains((*sent)[0], "her legs pass through the bench") {
		t.Fatalf("the writer should be told the fault: %v", *sent)
	}
	// A remake that marks as poorly goes to Discards without another.
	remade := card(first)
	if err := s.remake(ctx, a.ID, remade, "soft", wrong{misplaced: true, where: "floating", malformed: "three arms"}); err != nil {
		t.Fatal(err)
	}
	var status string
	var more int
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT status FROM dream_cards WHERE id=?", remade).Scan(&status); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_cards WHERE parent_card=?", remade).Scan(&more)
	}); err != nil {
		t.Fatal(err)
	}
	if status != "decided" || more != 0 || len(*sent) != 1 {
		t.Fatalf("a failed remake should be set aside without another: %s, %d more", status, more)
	}
}

// A malformed person is made again as asked, on another seed and once whatever the faults, and only the
// picture made in its place counts towards the day and its model.
func TestAMalformedPersonIsMadeAgainOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.ScreenStore(t)
	proposals := core.NewScheduler()
	s := New(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil), Scheduler: core.NewScheduler(), Proposals: &proposals, Publish: func(int64, string, any) error { return nil }})
	card := func(format, source, inputs string, parent any) (id int64) {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,source,parent_card,inputs,created_at)
				VALUES (?,?,'image','ready','A woman on a bench.','x',?,?,?,0) RETURNING id`, a.ID, format, source, parent, inputs).Scan(&id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,origin,created_at,updated_at)
				VALUES (?,?,'image','soft','{}','done','dream',?,0)`, id, a.ID, time.Now().UnixMilli()); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,hidden,created_at)
				VALUES (?,?,'image',?,1024,1024,0,'image/png','a bench','soft',1,0)`, a.ID, id, id); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, id)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	next := func(id int64) (status, prompt, inputs string) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT status,coalesce((SELECT prompt FROM dream_cards n WHERE n.parent_card=c.id),''),
				coalesce((SELECT inputs FROM dream_cards n WHERE n.parent_card=c.id),'') FROM dream_cards c WHERE id=?`, id).Scan(&status, &prompt, &inputs)
		}); err != nil {
			t.Fatal(err)
		}
		return status, prompt, inputs
	}
	counts := func() (today, judged int) {
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			q, err := s.OwnAllowance(ctx, tx, a.ID, "image", time.Now())
			if err != nil {
				return err
			}
			mix, err := learn.ReadMix(ctx, tx, a.ID, "image")
			today, judged = q.Used, mix.Judged["model:soft"].Total
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return today, judged
	}
	first := card("single", "explore", `{"model":"soft"}`, nil)
	if err := s.remake(ctx, a.ID, first, "soft", wrong{malformed: "three arms"}); err != nil {
		t.Fatal(err)
	}
	if status, prompt, inputs := next(first); status != "decided" || prompt != "A woman on a bench." || inputs != `{"model":"soft"}` {
		t.Fatalf("the idea should be made again as it was: %s %q %s", status, prompt, inputs)
	}
	if today, judged := counts(); today != 0 || judged != 0 {
		t.Errorf("a picture made again counts %d towards the day and %d against its model", today, judged)
	}
	again := card("single", "explore", `{"model":"soft"}`, first)
	if err := s.remake(ctx, a.ID, again, "soft", wrong{malformed: "three arms"}); err != nil {
		t.Fatal(err)
	}
	if status, prompt, _ := next(again); status != "decided" || prompt != "" {
		t.Fatalf("a second fault should be set aside without another: %s %q", status, prompt)
	}
	if today, judged := counts(); today != 1 || judged != 1 {
		t.Errorf("both pictures count %d towards the day and %d against their model, want 1 and 1", today, judged)
	}
	// A picture of something they saved is made again as any other idea's.
	saved := card("single", "saved", `{"model":"soft","saved":{"site":"civitai","key":"1"}}`, nil)
	if err := s.remake(ctx, a.ID, saved, "soft", wrong{malformed: "three arms"}); err != nil {
		t.Fatal(err)
	}
	if status, prompt, inputs := next(saved); status != "decided" || prompt != "A woman on a bench." || inputs != `{"model":"soft","saved":{"site":"civitai","key":"1"}}` {
		t.Errorf("a saved item's picture should be made again as it was: %s %q %s", status, prompt, inputs)
	}
	// A pair is judged side by side, and a change's prompt says only what it changed, so neither is made again.
	for _, id := range []int64{card("pair", "comparison", `{}`, nil), card("single", "change", `{}`, nil)} {
		if err := s.remake(ctx, a.ID, id, "soft", wrong{malformed: "three arms"}); err != nil {
			t.Fatal(err)
		}
		if status, _, _ := next(id); status != "ready" {
			t.Errorf("card %d with a fault is %s", id, status)
		}
	}
}

func TestSaveMarksNormalizesNoneFaults(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var media int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1024,1024,0,'image/png','a bench','soft',?) RETURNING id`, a.ID, time.Now().UnixMilli()).Scan(&media); err != nil {
			return err
		}
		return saveMarks(ctx, tx, media, wire.Marks{Artefacts: 7, Anatomy: 7, Placement: 4, Lettering: 10, Sharpness: 7, Composition: 7, Adherence: 7}, "None.", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	var items []checked
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		items, err = readChecked(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].fault != "" {
		t.Fatalf("none/N/A placement fault should be cleared, got %+v", items)
	}
}

func TestQualityStepCombinesQualityBriefReviewAndCaptionInOneVisionCall(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	hub := events.New()
	files, err := media.New(filepath.Join(t.TempDir(), "media"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	var visionCalls atomic.Int32
	var asked, reply atomic.Value
	reply.Store(`{"artifacts":9,"anatomy":10,"placement":9,"placement_fault":"none","whole":false,"fault":"A third arm","lettering":10,"sharpness":8,"composition":9,"adherence":9,"brief_score":8,"brief_note":"Matches coastal mood","title":"Harbour Dawn","caption":"A calm harbour at sunrise.","tags":["harbour","dawn"]}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/admin/fleet":
			io.WriteString(w, `{"version":"1.0","models":[{"id":"vis","state":"resident"}],"cards":[{"card":0,"free_bytes":1000}]}`)
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"vis","state":"resident","capabilities":{"chat":true,"image":true,"grammar":true}}]}`)
		case "/v1/chat/completions":
			visionCalls.Add(1)
			body, _ := io.ReadAll(r.Body)
			asked.Store(string(body))
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":"+strconv.Quote(reply.Load().(string))+"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	client := radiance.New(srv.URL, "")
	bg := upkeep.New(client.FleetLoad, upkeep.Window{}, 6000)
	gal := gallery.New(db, files, client, bg, hub, config.Models{Vision: "vis"}, config.Background{Captions: true}, nil)
	var jobID, cardID, projectID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,enabled)
			VALUES (?,'Coast','Coastal harbours at dawn','painterly','cars','{}',1) RETURNING id`, a.ID).Scan(&projectID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,source,prompt,reason,project_id,created_at)
			VALUES (?,'single','image','ready','series','a harbour at dawn','x',?,?) RETURNING id`, a.ID, projectID, time.Now().UnixMilli()).Scan(&cardID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&jobID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", cardID, jobID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	saved, err := files.Ingest(ctx, "harbour", media.Input{
		Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 16, Height: 16, Prompt: "a harbour at dawn", Model: "m", Hidden: true},
		Body:   io.NopCloser(&buf),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE media SET job_id=?,hidden=1 WHERE id=?", jobID, saved.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	q, p := core.NewScheduler(), core.NewScheduler()
	s := New(&core.Service{
		Services: plugin.Services{
			Store: db, Media: files, Radiance: client, Background: bg, Gallery: gal,
			Models: config.Models{Vision: "vis"}, Switches: config.Background{Captions: true, DreamReviews: true},
			Publish: func(int64, string, any) error { return nil },
		},
		Quality: &q, Proposals: &p,
	})
	if err := s.Step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if got := visionCalls.Load(); got != 1 {
		t.Fatalf("expected 1 combined vision call, got %d", got)
	}
	var aiScore int
	var aiNote, caption, described, malformed string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT ai_score,ai_note FROM dream_members WHERE card_id=? AND media_id=?", cardID, saved.ID).Scan(&aiScore, &aiNote); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT caption,described,(SELECT whole||q.fault FROM dream_quality q WHERE q.media_id=media.id) FROM media WHERE id=?", saved.ID).Scan(&caption, &described, &malformed)
	}); err != nil {
		t.Fatal(err)
	}
	if malformed != "0A third arm" {
		t.Errorf("the check kept %q of a malformed person", malformed)
	}
	if aiScore != 8 || aiNote != "Matches coastal mood" || caption != "A calm harbour at sunrise." || described != gal.Version() {
		t.Fatalf("combined vision did not persist all fields: score=%d note=%q caption=%q described=%q want=%q", aiScore, aiNote, caption, described, gal.Version())
	}
	// Checked again, it keeps the caption it has.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM dream_quality")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	first := asked.Load().(string)
	if err := s.Step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if again := asked.Load().(string); !strings.Contains(first, `\"caption\"`) || strings.Contains(again, `\"caption\"`) || visionCalls.Load() != 2 {
		t.Fatalf("a captioned picture was captioned again in %d calls: %s", visionCalls.Load(), again)
	}
	// A restart asks for nothing more.
	if err := s.Startup(ctx); err != nil || len(q.Waiting) != 1 {
		t.Fatalf("only the check just made should wake its account: %v %v", q.Waiting, err)
	}
	if err := s.Step(ctx, a.ID); err != nil || visionCalls.Load() != 2 {
		t.Fatalf("a scored picture was sent %d times: %v", visionCalls.Load(), err)
	}
	// A reply without a brief score still marks and captions the picture, and only the score is asked
	// for again, three requests at most.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM dream_quality; UPDATE dream_members SET ai_score=NULL; UPDATE media SET caption='',described=''")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	scored := reply.Load().(string)
	reply.Store(strings.Replace(scored, `"brief_score":8,`, "", 1))
	for try := range reviewAttempts + 1 {
		if err := s.Step(ctx, a.ID); err != nil {
			t.Fatal(err)
		}
		var attempts, sharpness int
		var delayed, unscored bool
		var caption string
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `SELECT q.attempts,q.sharpness,q.due>q.scored_at,x.caption,(SELECT ai_score IS NULL FROM dream_members)
				FROM dream_quality q JOIN media x ON x.id=q.media_id WHERE q.scored_at IS NOT NULL`).Scan(&attempts, &sharpness, &delayed, &caption, &unscored); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE dream_quality SET due=0")
			return err
		}); err != nil {
			t.Fatal(err)
		}
		want := min(try+1, reviewAttempts)
		if attempts != want || int(visionCalls.Load()) != 2+want || delayed != (try < reviewAttempts) || sharpness != 8 || caption == "" || !unscored {
			t.Fatalf("after try %d without a brief score: %d attempts in %d calls, delayed %t, sharpness %d, caption %q, unscored %t",
				try+1, attempts, visionCalls.Load(), delayed, sharpness, caption, unscored)
		}
	}
	// Nor does a restart ask again.
	restarted := core.NewScheduler()
	s.Quality = &restarted
	if err := s.Startup(ctx); err != nil || len(restarted.Waiting) != 0 {
		t.Fatalf("a restart queued a picture out of tries: %v %v", restarted.Waiting, err)
	}
	reply.Store(scored)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_quality SET attempts=0")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if n, err := s.Unreviewed(ctx); err != nil || n != 1 {
		t.Fatalf("%d pictures wait for a brief score: %v", n, err)
	}
	if err := s.Step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := s.Unreviewed(ctx); err != nil || n != 0 {
		t.Fatalf("%d pictures wait once scored: %v", n, err)
	}
	// Asked again for its score alone, a picture set aside keeps its reason; a leftover change isn't checked.
	reply.Store(strings.Replace(scored, `"whole":false,"fault":"A third arm"`, `"whole":true,"fault":"None."`, 1))
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='decided',decided_by='dream',pass_reason='glitch'; UPDATE dream_members SET ai_score=NULL; UPDATE dream_quality SET attempts=1,due=0")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Step(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	var kept string
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT whole||fault||(SELECT ai_score FROM dream_members) FROM dream_quality").Scan(&kept); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM dream_quality; UPDATE dream_cards SET source='change'")
		return err
	}); err != nil || kept != "0A third arm8" {
		t.Errorf("a picture set aside keeps %q: %v", kept, err)
	}
	if n, err := s.Unreviewed(ctx); err != nil || n != 0 {
		t.Errorf("%d changes wait for a check: %v", n, err)
	}
}
