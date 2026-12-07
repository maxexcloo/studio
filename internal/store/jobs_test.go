package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// An upscale that finishes after its image was trashed or purged goes to Trash with it, so the
// reaper removes it rather than keeping a hidden copy for good.
func TestUpscaleOfTrashedImageGoesToTrash(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	upscale := func(trashed, purged bool) Media {
		t.Helper()
		var image, job int64
		err := db.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
				VALUES (?,'image','a.png',64,64,0,'image/png','gum','m','{}','',0) RETURNING id`, a.ID).Scan(&image); err != nil {
				return err
			}
			return tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,created_at,updated_at)
				VALUES (?,'upscale','imagesr','{}',?,'running',0,0) RETURNING id`, a.ID, image).Scan(&job)
		})
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case purged:
			if _, err := db.write.ExecContext(ctx, "DELETE FROM media WHERE id = ?", image); err != nil {
				t.Fatal(err)
			}
		case trashed:
			if _, err := db.TrashMedia(ctx, a.ID, image); err != nil {
				t.Fatal(err)
			}
		}
		done, err := db.CompleteJob(ctx, Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")},
			[]Media{{Kind: "image", Path: "b.png", Width: 128, Height: 128, MIME: "image/png", Params: []byte("{}")}})
		if err != nil {
			t.Fatal(err)
		}
		copy, err := db.Media(ctx, a.ID, done.ResultIDs[0])
		if err != nil {
			t.Fatal(err)
		}
		return copy
	}
	if copy := upscale(false, false); copy.DeletedAt != nil {
		t.Fatalf("an upscale of a kept image went to Trash: %+v", copy)
	}
	if copy := upscale(true, false); copy.DeletedAt == nil {
		t.Fatal("an upscale of a trashed image stayed out of Trash")
	}
	if copy := upscale(false, true); copy.DeletedAt == nil {
		t.Fatal("an upscale of a purged image stayed out of Trash")
	}
}
