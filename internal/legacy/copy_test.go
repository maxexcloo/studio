package legacy

import (
	"bytes"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestImportCopiesEveryLegacyOriginal(t *testing.T) {
	h := newHarness(t)
	h.legacy(`INSERT INTO studio_gallery VALUES ('clip','{"id":"clip","ownerId":"owner","type":"video","status":"done","url":"/comfy/view?type=media&filename=v.mp4"}')`)
	h.file("media/v.mp4", "video")
	h.item("big", `"upscale":{"status":"done","url":"/comfy/view?type=media&filename=b.png","width":4096,"height":4096}`)
	h.file("media/b.png", "upscaled")
	h.item("child", `"parentItemId":"r0"`)
	h.row("broken", "broken.png", "")
	h.file("media/broken.png", "broken")
	h.sync()
	h.edit(`UPDATE media SET deleted_at=1 WHERE legacy_key='r1'; UPDATE media SET title='Kept' WHERE legacy_key='r2'`)
	rows := `SELECT group_concat(id||' '||legacy_key||' '||coalesce(parent_id,'-')||' '||coalesce(upscale_id,'-')||' '||hidden||' '||
		title||' '||created_at||' '||coalesce(deleted_at,'-'),', ') FROM (SELECT * FROM media ORDER BY id)`
	before := h.next(rows)
	if h.next(`SELECT count(*) FROM media WHERE path LIKE 'legacy:%'`) != "13" {
		t.Fatal("the sync did not reference every row in legacy")
	}

	stats, err := Run(t.Context(), h.from, h.to, false, io.Discard)
	if err != nil || stats.Copied != 4 || stats.MismatchCount() != 0 {
		t.Fatalf("copy: %+v %v", stats, err)
	}
	if left := h.next(`SELECT count(*) FROM media WHERE path LIKE 'legacy:%'`); left != "0" {
		t.Fatalf("%s media still name legacy originals", left)
	}
	if after := h.next(rows); after != before {
		t.Fatalf("copy changed media:\n%s\n%s", before, after)
	}
	err = filepath.WalkDir(filepath.Join(h.to, "studio", "legacy"), func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			t.Errorf("left %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if again, err := Run(t.Context(), h.from, h.to, false, io.Discard); err != nil || again.Copied != 0 {
		t.Fatalf("second copy: %+v %v", again, err)
	}

	var out bytes.Buffer
	if err := Verify(t.Context(), h.from, h.to, 100, &out); err != nil || !strings.Contains(out.String(), "Spot checks: 13 of 13 passed") {
		t.Fatalf("verify: %v\n%s", err, out.String())
	}
	copied := filepath.Join(h.to, "studio", h.next(`SELECT path FROM media WHERE legacy_key='clip'`))
	if err := os.WriteFile(copied, []byte("altered"), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := Verify(t.Context(), h.from, h.to, 100, &out); err == nil || !strings.Contains(out.String(), "- clip: copy") {
		t.Fatalf("verify passed an altered copy: %v\n%s", err, out.String())
	}
}
