package store_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// TestMigrationSplitsRecentPromptsByKind checks that migration 107 gives a prompt a row in every
// kind that ran it, each with its pin and that kind's uses, and keeps one without runs.
func TestMigrationSplitsRecentPromptsByKind(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	job := "INSERT INTO jobs(account_id,kind,model,prompt,negative_prompt,request,status,created_at,updated_at) VALUES (1,%s,'{}','done',%d,0)"
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "107",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		// The old trigger records each run in the one list.
		fmt.Sprintf(job, "'image','still','A harbour','blurry'", 10),
		fmt.Sprintf(job, "'image','still','a harbour ',''", 20),
		fmt.Sprintf(job, "'video','motion','A Harbour','blurry'", 30),
		fmt.Sprintf(job, "'audio','sound','a chime',''", 40),
		"UPDATE prompt_history SET pinned=1 WHERE prompt='A Harbour'",
		`INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned,uses) VALUES
			(1,'prompt','pinned unsent','','',50,1,0),(1,'prompt','a forgotten clip','motion','video',60,0,4)`,
	))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rows, err := db.ReadDB.QueryContext(ctx, "SELECT field,kind,prompt,model,pinned,uses,updated_at FROM prompt_history ORDER BY field,kind,prompt")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var field, kind, prompt, model string
		var pinned bool
		var uses, updated int
		if err := rows.Scan(&field, &kind, &prompt, &model, &pinned, &uses, &updated); err != nil {
			t.Fatal(err)
		}
		got = append(got, fmt.Sprint(field, "|", kind, "|", prompt, "|", model, "|", pinned, "|", uses, "|", updated))
	}
	want := []string{
		"negative|image|blurry|still|false|1|10",
		"negative|video|blurry|motion|false|1|30",
		"prompt|audio|a chime|sound|false|1|40",
		"prompt|image|A Harbour|still|true|2|20",
		"prompt|image|pinned unsent||true|0|50",
		"prompt|video|A Harbour|motion|true|1|30",
		"prompt|video|a forgotten clip|motion|false|4|60",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("recent prompts split as\n%q\nwant\n%q", got, want)
	}
	// With Recent Prompts enabled, a run counts in its own kind's list alone.
	if _, err := db.WriteDB.ExecContext(ctx, `INSERT INTO account_preferences(account_id,value) VALUES (1,'{"promptHistory":true}')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.WriteDB.ExecContext(ctx, fmt.Sprintf(job, "'video','motion','a chime',''", 70)); err != nil {
		t.Fatal(err)
	}
	if audio, err := db.Prompts.Recent(ctx, 1, "prompt", "audio", ""); err != nil || len(audio) != 1 || audio[0].Uses != 1 {
		t.Fatalf("a video run changed the audio's Recent: %+v %v", audio, err)
	}
	if video, err := db.Prompts.Recent(ctx, 1, "prompt", "video", "chime"); err != nil || len(video) != 1 || video[0].Kind != "video" {
		t.Fatalf("a video run should join the videos' Recent: %+v %v", video, err)
	}
}
