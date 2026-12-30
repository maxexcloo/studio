package store_test

import (
	"database/sql"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Each person in Taste's old cast waits as a character card, but for one a saved character already is.
func TestTastesCastBecomesCharacterCards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	long := strings.Repeat("a tall sailor with a grey braid ", 10)
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "999", `INSERT INTO accounts(id,subject,name) VALUES (1,'a','A'),(2,'b','B')`,
		`INSERT INTO characters(account_id,name,appearance) VALUES (1,'Mara','`+long+`'),(1,'Ines','A potter,
			 40 years old')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sets := migrationSets(t)
	for _, scope := range []string{"library", "taste"} {
		pluginsBefore(t, db, scope, sets[scope], "")
	}
	pluginsBefore(t, db, "dream", sets["dream"], "145")
	cast := `{"cast":["` + strings.TrimSpace(long[:200]) + `","a potter, 40 years old","an old diver"," "],"likes":{"text":"fog"}}`
	if _, err := db.WriteDB.ExecContext(ctx, `INSERT INTO taste_profiles(account_id,value) VALUES (1,?),(2,'{"cast":["an old diver"]}')`, cast); err != nil {
		t.Fatal(err)
	}
	if _, err := db.WriteDB.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at) VALUES (7,1,'single','image','decided','a reef','x',0);
		INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (3,1,'image','a.png',1,1,0,'image/png','','m',0);
		INSERT INTO dream_steers VALUES (1,7,3,1)`); err != nil {
		t.Fatal(err)
	}
	pluginsBefore(t, db, "dream", sets["dream"], "")
	var waiting []string
	var profile string
	var steers int
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_id||': '||(inputs->>'$.character.words') FROM dream_cards
			WHERE source='character' AND status='pending' AND id>7 ORDER BY id`)
		if err != nil {
			return err
		}
		if waiting, err = database.Collect(rows, func(rows *sql.Rows) (s string, err error) { return s, rows.Scan(&s) }); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT value,(SELECT count(*) FROM dream_steers) FROM taste_profiles WHERE account_id=1").Scan(&profile, &steers)
	}); err != nil {
		t.Fatal(err)
	}
	if want := []string{"1: an old diver", "2: an old diver"}; !slices.Equal(waiting, want) || profile != `{"likes":{"text":"fog"}}` || steers != 1 {
		t.Fatalf("waiting %q, want %q; profile %s; steers %d", waiting, want, profile, steers)
	}
}
