package dream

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
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestQualityMarksWaitForAnImageOnceAndWeighItsModel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	quality := newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), quality: &quality}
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
	if err := s.qualityStartup(ctx); err != nil {
		t.Fatal(err)
	}
	if _, waiting := quality.waiting[a.ID]; !waiting {
		t.Fatal("an unchecked Dream image should queue its account")
	}
	delete(quality.waiting, a.ID)
	var items []checked
	if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		if err = saveMarks(ctx, tx, media, marks{4, 4, 3, 10, 2, 6, 4}, " hazy face ", " legs through the bench ", time.Now()); err != nil {
			return err
		}
		items, err = readChecked(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.qualityStartup(ctx); err != nil {
		t.Fatal(err)
	}
	if _, waiting := quality.waiting[a.ID]; waiting {
		t.Fatal("a checked image should not wait again")
	}
	if len(items) != 1 || items[0].model != "soft" || items[0].overall() != 5 || items[0].Placement != 3 || items[0].fault != "legs through the bench" || items[0].words != 4 || items[0].pixels != 1024*1024 {
		t.Fatalf("the marks should read back with what made the image: %+v", items)
	}
	// One image says nothing yet; qualityAfter of them well under the middle model leave it a quarter of its weight.
	if kept := qualityWeights(items); len(kept) != 0 {
		t.Fatalf("too few checked images should not weigh a model: %v", kept)
	}
	soft := items[0]
	items = nil
	for range qualityAfter {
		items = append(items, soft, checked{model: "sharp", marks: marks{9, 9, 9, 9, 9, 9, 9}}, checked{model: "fair", marks: marks{8, 8, 8, 8, 8, 8, 8}})
	}
	m := mix{judged: map[string]tally{}, quality: qualityWeights(items)}
	if poor, fine := m.weight("model:soft"), m.weight("model:sharp"); poor != fine*qualityFloor {
		t.Fatalf("a poorly marked model should keep %v of its weight: %v against %v", qualityFloor, poor, fine)
	}
	if m.quality["fair"] != 1 {
		t.Fatalf("the middle model should keep its whole weight: %v", m.quality)
	}
}

func TestQualityReportNamesTheSettingsThatMarkApart(t *testing.T) {
	t.Parallel()
	var items []checked
	for range findingAfter {
		items = append(items,
			checked{model: "m", marks: marks{9, 9, 9, 9, 9, 9, 9}, pixels: 1024 * 1024, words: 150},
			checked{model: "m", marks: marks{6, 6, 0, 6, 6, 6, 6}, fault: "floating on the sofa", pixels: 1536 * 1536, words: 150, loras: true})
	}
	report := qualityReport(items)
	if len(report) != 1 || report[0].Checked != 2*findingAfter || report[0].Overall != 7.5 {
		t.Fatalf("a model's marks should average: %+v", report)
	}
	if report[0].Placement != 9 || len(report[0].Faults) != 3 || report[0].Faults[0] != "floating on the sofa" {
		t.Fatalf("placement should average over the images marked for it and name their faults: %+v", report[0])
	}
	want := []qualityFinding{{"no-loras", 3, findingAfter, findingAfter}, {"small", 3, findingAfter, findingAfter}}
	if got := report[0].Findings; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("findings should name the better side of each split that differs: %+v", got)
	}
}

func TestABadlyPlacedImageIsSetAsideAndMadeOnceMore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, _, sent := fakeChat(t, "resident", `{"prompt":"A woman sitting on the edge of a bench, both feet on the path."}`)
	proposals := newScheduler()
	s.scheduler, s.proposals, s.Publish = newScheduler(), &proposals, func(int64, string, any) error { return nil }
	// A verdict reads Taste's tables.
	db := newScreenStore(t)
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	s.Store, s.Taste = db, tasted(db, s.Radiance)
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
	if err := s.remake(ctx, a.ID, first, "soft", "her legs pass through the bench"); err != nil {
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
	if err := s.remake(ctx, a.ID, remade, "soft", "floating"); err != nil {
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

func TestSaveMarksNormalizesNoneFaults(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var media int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1024,1024,0,'image/png','a bench','soft',?) RETURNING id`, a.ID, time.Now().UnixMilli()).Scan(&media); err != nil {
			return err
		}
		return saveMarks(ctx, tx, media, marks{7, 7, 4, 10, 7, 7, 7}, "None", "N/A", time.Now())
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
	db, a := dreamStore(t)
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
	reply.Store(`{"artifacts":9,"anatomy":10,"placement":9,"placement_fault":"none","lettering":10,"sharpness":8,"composition":9,"adherence":9,"note":"none","brief_score":8,"brief_note":"Matches coastal mood","title":"Harbour Dawn","caption":"A calm harbour at sunrise.","tags":["harbour","dawn"]}`)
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
	bg := radiance.NewBackground(client.FleetLoad, radiance.Window{}, 6000)
	gal := gallery.New(db, files, client, bg, hub, config.Models{Vision: "vis"}, config.Background{Captions: true}, nil)
	var jobID, cardID, projectID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,options,enabled)
			VALUES (?,'Coast','Coastal harbours at dawn','painterly','cars','{}',1) RETURNING id`, a.ID).Scan(&projectID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,project_id,created_at)
			VALUES (?,'single','image','ready','a harbour at dawn','x',?,?) RETURNING id`, a.ID, projectID, time.Now().UnixMilli()).Scan(&cardID); err != nil {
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
		Record: store.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 16, Height: 16, Prompt: "a harbour at dawn", Model: "m", Hidden: true},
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
	q, p := newScheduler(), newScheduler()
	s := &service{
		Services: plugin.Services{
			Store: db, Media: files, Radiance: client, Background: bg, Gallery: gal,
			Models: config.Models{Vision: "vis"}, Switches: config.Background{Captions: true, DreamReviews: true},
			Publish: func(int64, string, any) error { return nil },
		},
		quality: &q, proposals: &p,
	}
	if err := s.qualityStep(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if got := visionCalls.Load(); got != 1 {
		t.Fatalf("expected 1 combined vision call, got %d", got)
	}
	var aiScore int
	var aiNote, caption, described string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT ai_score,ai_note FROM dream_members WHERE card_id=? AND media_id=?", cardID, saved.ID).Scan(&aiScore, &aiNote); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT caption,described FROM media WHERE id=?", saved.ID).Scan(&caption, &described)
	}); err != nil {
		t.Fatal(err)
	}
	if aiScore != 8 || aiNote != "Matches coastal mood" || caption != "A calm harbour at sunrise." || described != gal.Version {
		t.Fatalf("combined vision did not persist all fields: score=%d note=%q caption=%q described=%q want=%q", aiScore, aiNote, caption, described, gal.Version)
	}
	// Checked again, it keeps the caption it has.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM dream_quality")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	first := asked.Load().(string)
	if err := s.qualityStep(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if again := asked.Load().(string); !strings.Contains(first, `\"caption\"`) || strings.Contains(again, `\"caption\"`) || visionCalls.Load() != 2 {
		t.Fatalf("a captioned picture was captioned again in %d calls: %s", visionCalls.Load(), again)
	}
	// A restart asks for nothing more.
	if err := s.qualityStartup(ctx); err != nil || len(q.waiting) != 1 {
		t.Fatalf("only the check just made should wake its account: %v %v", q.waiting, err)
	}
	if err := s.qualityStep(ctx, a.ID); err != nil || visionCalls.Load() != 2 {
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
		if err := s.qualityStep(ctx, a.ID); err != nil {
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
	restarted := newScheduler()
	s.quality = &restarted
	if err := s.qualityStartup(ctx); err != nil || len(restarted.waiting) != 0 {
		t.Fatalf("a restart queued a picture out of tries: %v %v", restarted.waiting, err)
	}
	reply.Store(scored)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_quality SET attempts=0")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if n, err := s.unreviewed(ctx); err != nil || n != 1 {
		t.Fatalf("%d pictures wait for a brief score: %v", n, err)
	}
	if err := s.qualityStep(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := s.unreviewed(ctx); err != nil || n != 0 {
		t.Fatalf("%d pictures wait once scored: %v", n, err)
	}
}
