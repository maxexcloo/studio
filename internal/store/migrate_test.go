package store

import (
	"database/sql"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

// migrationSets are the plugins' migration directories by scope, as Studio's core parts and
// plugins apply them.
func migrationSets(t *testing.T) map[string]string {
	t.Helper()
	dirs, err := filepath.Glob("../plugins/*/migrations")
	if err != nil {
		t.Fatal(err)
	}
	sets := map[string]string{"library": "../library/migrations"}
	for _, dir := range dirs {
		sets[filepath.Base(filepath.Dir(dir))] = dir
	}
	return sets
}

// scopes lists the sets as Studio applies them: Library first, and Taste before Dream, which needs it.
func scopes(sets map[string]string) []string {
	first := []string{"library", "taste"}
	return append(first, slices.DeleteFunc(slices.Sorted(maps.Keys(sets)), func(scope string) bool { return slices.Contains(first, scope) })...)
}

func TestMigrationNamesIncrease(t *testing.T) {
	t.Parallel()
	for _, dir := range append(slices.Collect(maps.Values(migrationSets(t))), "../assistant/migrations") {
		if _, err := Migrations(os.DirFS(dir)); err != nil {
			t.Errorf("%s: %v", dir, err)
		}
	}
	for _, bad := range [][]Migration{{{Name: "001_a.sql"}, {Name: "001_b.sql"}}, {{Name: "0015_b.sql"}, {Name: "002_a.sql"}}, {{Name: "next.sql"}}} {
		if checkMigrationNames(bad) == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

// tableStep is a statement that makes a table, names one anew or drops it.
var tableStep = regexp.MustCompile(`(?im)^\s*(?:CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?|ALTER\s+TABLE\s+"?(\w+)"?\s+RENAME\s+TO\s+)"?(\w+)`)

// handedOver are the tables that changed owner after the migrations making them were frozen, with the
// sets that make or drop each. Library's old LoRA ratings go to Taste, whose first start reads and drops
// them, making an empty table to read where Library never ran; Library can't drop them itself, as it runs
// first and ratings Taste has yet to read would go. Chat's recreations are the assistant's, which keeps
// them under Chat's name with Chat off (internal/plugins/chat/migrations/migrations.go).
var handedOver = map[string][]string{
	"chat_recreations":     {"assistant", "chat"},
	"library_lora_ratings": {"library", "taste"},
}

// Every other table belongs to one set of migrations, and no other makes or drops it.
func TestEachTableHasOneOwner(t *testing.T) {
	t.Parallel()
	sets := migrationSets(t)
	sets["assistant"], sets["store"] = "../assistant/migrations", "migrations"
	touched := map[string][]string{}
	for _, scope := range slices.Sorted(maps.Keys(sets)) {
		source := os.DirFS(sets[scope])
		steps, err := Migrations(source)
		if err != nil {
			t.Fatal(err)
		}
		folded, err := history(source)
		if err != nil {
			t.Fatal(err)
		}
		if steps = steps[len(folded):]; len(folded) > 0 {
			baseline, err := os.ReadFile(filepath.Join(sets[scope], "baseline.sql"))
			if err != nil {
				t.Fatal(err)
			}
			steps = append([]Migration{{"baseline.sql", string(baseline)}}, steps...)
		}
		seen := map[string]bool{}
		for _, step := range steps {
			for _, m := range tableStep.FindAllStringSubmatch(step.SQL, -1) {
				// A table made only to take another's name is no table of its own.
				delete(seen, m[1])
				seen[m[2]] = true
			}
		}
		for table := range seen {
			touched[table] = append(touched[table], scope)
		}
	}
	if len(touched) < 50 {
		t.Fatalf("read only %d tables", len(touched))
	}
	for table, scopes := range touched {
		if len(scopes) > 1 && !slices.Equal(scopes, handedOver[table]) {
			t.Errorf("%v all make or drop table %s, which only one may", scopes, table)
		}
	}
	for table, scopes := range handedOver {
		if !slices.Equal(touched[table], scopes) {
			t.Errorf("%s is made or dropped by %v, no longer %v", table, touched[table], scopes)
		}
	}
}

// A new database starts from each set's baseline and an older one replays the history the baseline
// folds in, so both must end with the same schema, records and first rows.
func TestBaselinesMatchTheirHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	const all = "999"
	open := func(path string) *Store {
		db, err := Open(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(db.Close)
		// Items made before a plugin is turned on, which its first start reads.
		if _, err := db.write.ExecContext(ctx, `INSERT INTO accounts(id,subject,name) VALUES (1,'local','Studio');
			INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at,deleted_at,verdict) VALUES
				(1,1,'image','a.png',1,1,0,'image/png','a','m',0,NULL,'star'),(2,1,'image','b.png',1,1,0,'image/png','b','m',0,NULL,'neutral'),
				(3,1,'image','c.png',1,1,0,'image/png','c','m',0,1,'neutral');
			INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES
				(1,1,'image','m','{}','done',0,0),(2,1,'image','m','{}','done',4102444800000,0);
			INSERT INTO model_capabilities(model,card) VALUES ('m','{}'),('unknown',NULL)`); err != nil {
			t.Fatal(err)
		}
		return db
	}
	fresh, replayed := open(filepath.Join(t.TempDir(), "studio.sqlite")), open(databaseBefore(t, all))
	compare := func(scope string) {
		t.Helper()
		got, want := contents(t, fresh), contents(t, replayed)
		for name := range want {
			if got[name] != want[name] {
				t.Errorf("%s baseline: %s is\n%s\nwant\n%s", label(scope), name, got[name], want[name])
			}
			delete(got, name)
		}
		for name := range got {
			t.Errorf("%s baseline: %s is not in its history", label(scope), name)
		}
	}
	compare("")
	sets := migrationSets(t)
	for _, scope := range scopes(sets) {
		if err := fresh.MigratePlugin(ctx, scope, os.DirFS(sets[scope])); err != nil {
			t.Fatal(err)
		}
		pluginsBefore(t, replayed, scope, sets[scope], all)
		compare(scope)
		if scope == "library" {
			// Library's old LoRA ratings, which Taste's first start takes over.
			for _, db := range []*Store{fresh, replayed} {
				if _, err := db.write.ExecContext(ctx, "INSERT INTO library_lora_ratings VALUES (1,'ink','star',0),(1,'neon','hide',0)"); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
}

// contents is a database's schema, without spacing or quoted names, and its tables' rows.
func contents(t *testing.T, db *Store) map[string]string {
	t.Helper()
	query := func(query string) (out [][]string) {
		rows, err := db.read.QueryContext(t.Context(), query)
		if err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		defer rows.Close()
		columns, _ := rows.Columns()
		for rows.Next() {
			values, into := make([]sql.NullString, len(columns)), make([]any, len(columns))
			for i := range values {
				into[i] = &values[i]
			}
			if err := rows.Scan(into...); err != nil {
				t.Fatal(err)
			}
			row := make([]string, len(columns))
			for i, value := range values {
				row[i] = value.String
			}
			out = append(out, row)
		}
		return out
	}
	found := map[string]string{}
	spacing := strings.NewReplacer(" ", "", "\t", "", "\n", "", `"`, "")
	// Indexes and triggers keep their order within a table, which the planner and SQLite read them in.
	for _, row := range query("SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_master ORDER BY rowid") {
		kind, name, table, schema := row[0], row[1], row[2], row[3]
		found[kind+" "+name] = spacing.Replace(schema)
		if kind != "table" {
			found[kind+" order of "+table] += name + " "
		}
		if kind == "table" && !strings.HasPrefix(name, "media_search") && name != "sqlite_stat1" && name != "sqlite_stat4" && name != "sqlite_sequence" {
			columns := "*"
			if name == "schema_migrations" {
				columns = "scope,name"
			}
			found["rows of "+name] = fmt.Sprint(query("SELECT " + columns + " FROM " + name))
		}
	}
	return found
}

func TestMigrationsApplyByName(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Each file fails if it runs twice.
	table := func(name string) *fstest.MapFile {
		return &fstest.MapFile{Data: []byte("CREATE TABLE " + name + " (id INTEGER);")}
	}
	set := fstest.MapFS{"001_a.sql": table("fixture_a"), "003_c.sql": table("fixture_c")}
	if err := db.MigratePlugin(ctx, "fixture", set); err != nil {
		t.Fatal(err)
	}
	set["004_d.sql"] = table("fixture_d")
	if err := db.MigratePlugin(ctx, "fixture", set); err != nil {
		t.Fatalf("a later migration was not applied alone: %v", err)
	}
	set["002_b.sql"] = table("fixture_b")
	if err := db.MigratePlugin(ctx, "fixture", set); err == nil || !strings.Contains(err.Error(), "sorts before") {
		t.Fatalf("a migration numbered below an applied one was not refused: %v", err)
	}
	delete(set, "002_b.sql")
	delete(set, "004_d.sql")
	if err := db.MigratePlugin(ctx, "fixture", set); err == nil {
		t.Fatal("a database with migrations unknown to the binary was accepted")
	}

	versions, err := db.SchemaVersions(ctx)
	if err != nil || versions.Plugins["fixture"] != 3 || versions.Store == 0 {
		t.Fatalf("unexpected schema versions %+v: %v", versions, err)
	}

	// A CRLF history.sql (as from a Windows checkout) keeps clean names and pairs with later files.
	crlf := fstest.MapFS{
		"baseline.sql": {Data: []byte("CREATE TABLE crlf_a (id INTEGER);\r\nCREATE TABLE crlf_b (id INTEGER);\r\n")},
		"history.sql":  {Data: []byte("-- migration: 001_a.sql\r\nCREATE TABLE crlf_a (id INTEGER);\r\n\r\n-- migration: 002_b.sql\r\nCREATE TABLE crlf_b (id INTEGER);\r\n")},
		"003_c.sql":    table("crlf_c"),
	}
	if err := db.MigratePlugin(ctx, "crlf", crlf); err != nil {
		t.Fatalf("baseline + incremental with CRLF history: %v", err)
	}
	if err := db.MigratePlugin(ctx, "crlf", crlf); err != nil {
		t.Fatalf("re-running CRLF history: %v", err)
	}
	var names []string
	rows, err := db.read.QueryContext(ctx, "SELECT name FROM schema_migrations WHERE scope='crlf' ORDER BY name")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	if !slices.Equal(names, []string{"001_a.sql", "002_b.sql", "003_c.sql"}) {
		t.Fatalf("recorded CRLF migration names = %q", names)
	}
}

// Deleting an item or a Dream card must find what references it by index, since a scan of a
// table that grows with the gallery holds the only write connection.
func TestDeletesSearchReferencesByIndex(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sets := migrationSets(t)
	for _, scope := range scopes(sets) {
		if err := db.MigratePlugin(ctx, scope, os.DirFS(sets[scope])); err != nil {
			t.Fatal(err)
		}
	}
	for _, statement := range []string{"DELETE FROM media WHERE id=1", "DELETE FROM dream_cards WHERE id=1"} {
		rows, err := db.read.QueryContext(ctx, "EXPLAIN QUERY PLAN "+statement)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			// dream_steers holds at most one row per account.
			if strings.HasPrefix(detail, "SCAN ") && detail != "SCAN dream_steers" {
				t.Errorf("%s: %s", statement, detail)
			}
		}
		rows.Close()
	}
}
