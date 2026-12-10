package dream

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// before is a migration set without its files from first on.
func before(source fs.FS, first string) fstest.MapFS {
	out := fstest.MapFS{}
	names, _ := fs.Glob(source, "*.sql")
	for _, name := range names {
		if name < first {
			body, _ := fs.ReadFile(source, name)
			out[name] = &fstest.MapFile{Data: body}
		}
	}
	return out
}

func TestFieldsMigrationMovesQueriedJSONToColumns(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	tastes, err := taste.Plugin{}.Configure(plugin.Services{Radiance: &radiance.Client{}, Models: config.Models{Embedding: "e"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "taste", tastes.Migrations); err != nil {
		t.Fatal(err)
	}
	dreams, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "dream", before(dreams, "011")); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "fixture-owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	stored := `{"loras":["ink"],"localTaste":true,"person":"p1","constraints":{"models":["m"],"resolutions":["1024x1024","1280x720","848x480"]}}`
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, statement := range []string{
			`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
				VALUES (?1,'image','a.png',1,1,0,'image/png','reef','m','{}','',0)`,
			`INSERT INTO dream_projects(id,account_id,name,description,styles,avoid,enabled,options) VALUES (1,?1,'Reef','a reef','','',1,'` + stored + `'),
				(2,?1,'Plain','plain','','',1,'{"constraints":{}}')`,
			`INSERT INTO dream_project_versions(project_id,version,name,description,styles,avoid,enabled,options) VALUES (1,1,'Reef','a reef','','',1,'` + stored + `')`,
			`INSERT INTO dream_proposals(account_id,project_id,body,created_at) VALUES (?1,1,'{"name":"Reef","constraints":{"resolutions":["720x1280"]}}',0)`,
			`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source,project_id,review_score,review_note,inputs)
				VALUES (1,?1,'pair','image','decided','reef','',0,'comparison',1,8,'nice',
				'{"idea":"comparison","axis":"model","subject":"model:m","sides":[{"label":"A"}],"models":["m"],"seed":7,"sourceMedia":1}')`,
			`INSERT INTO dream_members(card_id,media_id,choice,review_score,review_note,review_attempts,review_due,reviewed_at)
				VALUES (1,1,'keep',3,'misses the brief',1,5,6)`,
		} {
			if _, err := tx.ExecContext(ctx, statement, a.ID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "dream", dreams); err != nil {
		t.Fatal(err)
	}
	var personScore, aiScore, attempts, due, reviewed int
	var personNote, aiNote, axis, subject, inputs string
	var local, versionLocal, plainLocal bool
	var resolutions, versionResolutions, plainOptions, proposal, projectOptions string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		for _, q := range []struct {
			query string
			into  []any
		}{
			{"SELECT person_score,person_note,axis,subject,inputs FROM dream_cards WHERE id=1", []any{&personScore, &personNote, &axis, &subject, &inputs}},
			{"SELECT ai_score,ai_note,ai_attempts,ai_due,ai_reviewed_at FROM dream_members WHERE card_id=1", []any{&aiScore, &aiNote, &attempts, &due, &reviewed}},
			{"SELECT local_taste,options->'$.constraints.resolutions',options FROM dream_projects WHERE id=1", []any{&local, &resolutions, &projectOptions}},
			{"SELECT local_taste,options FROM dream_projects WHERE id=2", []any{&plainLocal, &plainOptions}},
			{"SELECT local_taste,options->'$.constraints.resolutions' FROM dream_project_versions", []any{&versionLocal, &versionResolutions}},
			{"SELECT body->'$.constraints.resolutions' FROM dream_proposals", []any{&proposal}},
		} {
			if err := tx.QueryRowContext(ctx, q.query).Scan(q.into...); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if personScore != 8 || personNote != "nice" || aiScore != 3 || aiNote != "misses the brief" || attempts != 1 || due != 5 || reviewed != 6 {
		t.Fatalf("reviews not kept: %d %q %d %q %d %d %d", personScore, personNote, aiScore, aiNote, attempts, due, reviewed)
	}
	if axis != "model" || subject != "model:m" || inputs != `{"sides":[{"label":"A"}],"sourceMedia":1}` {
		t.Fatalf("comparison inputs not moved: %q %q %s", axis, subject, inputs)
	}
	sizes := `{"image":["1024x1024"],"video":["1280x720","848x480"]}`
	if !local || !versionLocal || plainLocal || resolutions != sizes || versionResolutions != sizes ||
		proposal != `{"image":[],"video":["720x1280"]}` || plainOptions != `{"constraints":{}}` {
		t.Fatalf("project options not moved: %v %v %v %s %s %s %s", local, versionLocal, plainLocal, resolutions, versionResolutions, proposal, plainOptions)
	}
	var o options
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		p, err := getProject(ctx, tx, a.ID, 1)
		o = options{LoRAs: p.Brief.LoRAs, Constraints: p.Constraints, Person: p.Person}
		if err == nil && !p.LocalTaste {
			t.Errorf("the project should keep its local taste")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(o.LoRAs) != 1 || o.Person != "p1" || len(o.Constraints.Resolutions.Video) != 2 {
		t.Fatalf("project not read back: %+v from %s", o, projectOptions)
	}
}
