package dream

import (
	"database/sql"
	"testing"
	"time"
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
		if err = saveMarks(ctx, tx, media, marks{4, 4, 10, 2, 6, 4}, " hazy face ", time.Now()); err != nil {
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
	if len(items) != 1 || items[0].model != "soft" || items[0].overall() != 5 || items[0].words != 4 || items[0].pixels != 1024*1024 {
		t.Fatalf("the marks should read back with what made the image: %+v", items)
	}
	// One image says nothing yet; qualityAfter of them at 5 of 10 leave the model a quarter of its weight.
	if kept := qualityWeights(items); len(kept) != 0 {
		t.Fatalf("too few checked images should not weigh a model: %v", kept)
	}
	for len(items) < qualityAfter {
		items = append(items, items[0])
	}
	m := mix{judged: map[string]tally{}, quality: qualityWeights(items)}
	if poor, fine := m.weight("model:soft"), m.weight("model:sharp"); poor != fine*qualityFloor {
		t.Fatalf("a poorly marked model should keep %v of its weight: %v against %v", qualityFloor, poor, fine)
	}
}

func TestQualityReportNamesTheSettingsThatMarkApart(t *testing.T) {
	t.Parallel()
	var items []checked
	for range findingAfter {
		items = append(items,
			checked{model: "m", marks: marks{9, 9, 9, 9, 9, 9}, pixels: 1024 * 1024, words: 150},
			checked{model: "m", marks: marks{6, 6, 6, 6, 6, 6}, pixels: 1536 * 1536, words: 150, loras: true})
	}
	report := qualityReport(items)
	if len(report) != 1 || report[0].Checked != 2*findingAfter || report[0].Overall != 7.5 {
		t.Fatalf("a model's marks should average: %+v", report)
	}
	want := []qualityFinding{{"no-loras", 3, findingAfter, findingAfter}, {"small", 3, findingAfter, findingAfter}}
	if got := report[0].Findings; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("findings should name the better side of each split that differs: %+v", got)
	}
}
