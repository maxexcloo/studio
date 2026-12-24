package dream

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// A LoRA added to a project joins its preferred LoRAs; a picture added becomes what its ideas start
// from; removing a source keeps what it brought.
func TestSourcesJoinTheProject(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	s := &service{Store: db, Taste: tasted(db, nil), scheduler: newScheduler(), Publish: func(int64, string, any) error { return nil }}
	var p project
	var media int64
	err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		input := projectInput{Name: "Reef", Enabled: true, Brief: brief{Description: "a moonlit reef"}}
		if p, err = writeProject(ctx, tx, a.ID, 0, input, change{by: "you"}); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','x',1,1,0,'image/png','glowing coral at dusk','m',0) RETURNING id`, a.ID).Scan(&media)
	})
	if err != nil {
		t.Fatal(err)
	}
	id := strconv.FormatInt(p.ID, 10)
	add := func(body string) source {
		t.Helper()
		r := httptest.NewRequestWithContext(ctx, "POST", "/", strings.NewReader(body))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		s.addSource(w, r, a)
		var out source
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("add %s: %d %s", body, w.Code, w.Body)
		}
		return out
	}
	lora := add(`{"kind":"lora","site":"civitai","title":"Coral","name":"coral-v2"}`)
	add(`{"kind":"image","site":"civitai","title":"Dusk","media":[` + strconv.FormatInt(media, 10) + `]}`)
	var lines []string
	err = db.Read(ctx, func(tx *sql.Tx) (err error) {
		if p, err = getProject(ctx, tx, a.ID, p.ID); err != nil {
			return err
		}
		lines, err = sourceLines(ctx, tx, a.ID, p.ID)
		return err
	})
	if err != nil || !slices.Equal(p.Brief.LoRAs, []string{"coral-v2"}) || lora.Note != "Joined the project's LoRAs" {
		t.Fatalf("the LoRA should join the project's: %+v %+v %v", p.Brief, lora, err)
	}
	if !slices.Equal(lines, []string{"Dusk: glowing coral at dusk"}) {
		t.Errorf("the picture's prompt should reach the writer: %q", lines)
	}
	r := httptest.NewRequestWithContext(ctx, "DELETE", "/", nil)
	r.SetPathValue("id", id)
	r.SetPathValue("source", strconv.FormatInt(lora.ID, 10))
	w := httptest.NewRecorder()
	s.removeSource(w, r, a)
	if w.Code != 204 {
		t.Fatalf("remove: %d %s", w.Code, w.Body)
	}
	_ = db.Read(ctx, func(tx *sql.Tx) (err error) { p, err = getProject(ctx, tx, a.ID, p.ID); return err })
	if !slices.Equal(p.Brief.LoRAs, []string{"coral-v2"}) {
		t.Errorf("removing a source should keep what it brought: %+v", p.Brief)
	}
}
