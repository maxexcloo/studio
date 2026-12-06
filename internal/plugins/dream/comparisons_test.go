package dream

import (
	"database/sql"
	"encoding/binary"
	"math"
	"testing"
	"time"
)

func TestEnhancersAreComparedOnlyOnOrOff(t *testing.T) {
	source := base{model: "a", params: map[string]any{}}
	catalogue := map[string][]string{"a": {"add_detail", "ink"}}
	for range 50 {
		for _, x := range comparisonAxes(source, []string{"a"}, catalogue, nil, learnt{}) {
			switch x.name {
			case "lora":
				if x.subject != "lora:add_detail" || x.third != nil || x.sides[0].Label != "With add_detail" || x.sides[1].Label != "Without add_detail" {
					t.Fatalf("an enhancer should be compared with and without it: %+v", x)
				}
			case "strength":
				if x.subject != "strength:ink" {
					t.Fatalf("an enhancer's strength should never be compared: %+v", x)
				}
			}
		}
	}
	for _, x := range comparisonAxes(source, []string{"a"}, catalogue, nil, learnt{onOff: onOff{"add_detail": false, "ink": true}}) {
		if x.name == "strength" && x.subject != "strength:add_detail" {
			t.Fatalf("Compare As On/Off in the Library should decide: %+v", x)
		}
	}
}

func TestOnlyANameMarksAnEnhancer(t *testing.T) {
	ctx := t.Context()
	db, _ := dreamStore(t)
	var o onOff
	err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `CREATE TABLE library_items(id TEXT,name TEXT,data TEXT,owner_id INTEGER,kind TEXT);
			INSERT INTO library_items VALUES
			('mira','Mira','{"tags":["realistic","detailed"],"triggers":["realistic skin"],"civitai":{"tags":["realistic","character"]}}',0,'loras'),
			('civitai:1','Pony Realism Slider','{}',0,'loras')`)
		if err != nil {
			return err
		}
		o, err = readOnOff(ctx, tx)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if o.has("mira") || !o.has("civitai:1") {
		t.Fatalf("a character tagged realistic is no enhancer, a LoRA named Realism is: %v", o)
	}
}

func TestComparisonsWithoutAPreferenceSettleTheirSubject(t *testing.T) {
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i, choices := range [][]string{{"pass", "pass"}, {"keep", "keep"}, {"pass", "pass"}, {"keep", "pass"}} {
			card := comparisonCard(t, tx, a.ID, "decided", `{"subject":"lora:ink"}`, int64(i+1)*60000, nil)
			for _, choice := range choices {
				if _, err := tx.ExecContext(ctx, "INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,?)", card, mediaRow(t, tx, a.ID, nil), choice); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var k learnt
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { k.subjects, err = subjectRecords(ctx, tx, a.ID); return err }); err != nil {
		t.Fatal(err)
	}
	if !k.subjects["lora:ink"].settled() {
		t.Fatalf("three comparisons in a row without a preference should settle ink: %v", k.subjects)
	}
	source := base{model: "a", params: map[string]any{}}
	for _, x := range comparisonAxes(source, []string{"a"}, map[string][]string{"a": {"ink", "glow"}}, nil, k) {
		if x.name == "lora" && x.subject != "lora:glow" {
			t.Fatalf("a settled LoRA should not be compared on or off: %+v", x)
		}
	}
}

// comparisonCard adds a comparison card; with sides, a job made each side's result, with its vector
// where it has one.
func comparisonCard(t *testing.T, tx *sql.Tx, account int64, status, inputs string, age int64, sides [][]float32) int64 {
	t.Helper()
	var card int64
	if err := tx.QueryRow(`INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at,decided_at,source,inputs)
		VALUES (?1,'pair',?2,'image',?3,'reef','x',0,iif(?3='decided',?4,NULL),'comparison',?5) RETURNING id`,
		account, max(2, len(sides)), status, time.Now().UnixMilli()-age, inputs).Scan(&card); err != nil {
		t.Fatal(err)
	}
	for _, vector := range sides {
		media := mediaRow(t, tx, account, vector)
		var job int64
		if err := tx.QueryRow(`INSERT INTO jobs(account_id,kind,model,request,status,result_ids,created_at,updated_at)
			VALUES (?,'image','a','{}','done',json_array(?),0,0) RETURNING id`, account, media).Scan(&job); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec("INSERT INTO dream_jobs(card_id,job_id) VALUES (?,?)", card, job); err != nil {
			t.Fatal(err)
		}
	}
	return card
}

// mediaRow adds a staged result, with its vector where it has one.
func mediaRow(t *testing.T, tx *sql.Tx, account int64, vector []float32) int64 {
	t.Helper()
	var id int64
	if err := tx.QueryRow(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,hidden)
		VALUES (?,'image','x',1,1,0,'image/png','reef','a','{}','dream:1',0,1) RETURNING id`, account).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if vector != nil {
		raw := make([]byte, 4*len(vector))
		for i, v := range vector {
			binary.LittleEndian.PutUint32(raw[4*i:], math.Float32bits(v))
		}
		if _, err := tx.Exec("INSERT INTO media_vectors VALUES (?,?,'e',?)", id, account, raw); err != nil {
			t.Fatal(err)
		}
	}
	return id
}
