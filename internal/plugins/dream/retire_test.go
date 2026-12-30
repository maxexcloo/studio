package dream

import (
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Waiting cards made on a broken MOSS record before its fix, or at 8 steps on a MOSS model trained
// for more, pass as glitches; later or other cards stay.
func TestBrokenMossCardsRetireAsGlitches(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	const fixed = 1797408000000
	cards := map[string]int64{}
	steps, err := database.Migrations(migrations.Files)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for name, made := range map[string]struct {
			model, status, request string
			at                     int64
		}{
			"broken":   {"kromoss", "ready", `{"num_inference_steps":8}`, fixed - 1},
			"after":    {"kromoss", "ready", `{"num_inference_steps":8}`, fixed},
			"other":    {"krea2", "ready", `{"num_inference_steps":8}`, fixed - 1},
			"decided":  {"moss-image-sft-turbo", "decided", "{}", fixed - 1},
			"eight":    {"moss-image-mix-v2", "ready", `{"num_inference_steps":8}`, fixed},
			"recorded": {"moss-image-mix-v2", "ready", "{}", fixed},
		} {
			var id, job int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single','image',?,'fixture','fixture',0,'explore') RETURNING id`, a.ID, made.status).Scan(&id); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
				VALUES (?,'image',?,?,'done',?,0) RETURNING id`, a.ID, made.model, made.request, made.at).Scan(&job); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", id, job); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,hidden)
				VALUES (?,'image','x',1,1,0,'image/png','fixture',?,0,?,1)`, a.ID, made.model, job); err != nil {
				return err
			}
			cards[name] = id
		}
		for _, step := range steps {
			if step.Name == "020_retire_moss_glitches.sql" || step.Name == "021_retire_moss_eight_steps.sql" {
				if _, err := tx.ExecContext(ctx, step.SQL); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for name, id := range cards {
		var status, verdict, reason, by string
		var members int
		var rating sql.NullInt64
		if err := db.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT status,coalesce(verdict,''),pass_reason,decided_by,rating_id,
				(SELECT count(*) FROM dream_members m WHERE m.card_id=c.id AND m.choice='pass') FROM dream_cards c WHERE id=?`, id).
				Scan(&status, &verdict, &reason, &by, &rating, &members)
		}); err != nil {
			t.Fatal(err)
		}
		retired := status == "decided" && verdict == "dislike" && reason == "glitch" && by == "dream" && members == 1 && !rating.Valid
		if retired != (name == "broken" || name == "eight") {
			t.Errorf("%s: %s %q %q by %s, %d passed", name, status, verdict, reason, by, members)
		}
	}
	var hidden int
	_ = db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM media WHERE hidden=1 AND verdict='neutral'").Scan(&hidden)
	})
	if hidden != 6 {
		t.Errorf("retiring should leave every result's verdict and visibility alone: %d", hidden)
	}
}
