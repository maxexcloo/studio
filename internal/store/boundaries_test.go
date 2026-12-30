package store_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The store's parts import only those before them here, so each is read and tested without the rest;
// "." is the store itself, which opens them. A new part takes its place in this list.
var parts = []string{"database", "provenance", "models", "accounts", "characters", "settings", "recentprompts", "items", "listing", "jobs", "statistics", "."}

func TestPartsImportOnlyThoseBeforeThem(t *testing.T) {
	t.Parallel()
	const store = "github.com/maxexcloo/studio/internal/store"
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.IsDir() && entry.Name() != "migrations" && !slices.Contains(parts, entry.Name()) {
			t.Errorf("%s has no place among the store's parts", entry.Name())
		}
	}
	for i, part := range parts {
		files, err := filepath.Glob(filepath.Join(part, "*.go"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s: %d files, %v", part, len(files), err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ImportsOnly)
			if err != nil {
				t.Fatal(err)
			}
			for _, spec := range f.Imports {
				path, _ := strconv.Unquote(spec.Path.Value)
				other, ok := strings.CutPrefix(path, store)
				if !ok {
					continue
				}
				if other = strings.TrimPrefix(other, "/"); other == "" {
					other = "."
				}
				if !slices.Contains(parts[:i], other) {
					t.Errorf("%s imports %s, which doesn't come before it", file, path)
				}
			}
		}
	}
}

// verb begins a statement that adds to, changes or takes from a table.
const verb = `\b(?:(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO|DELETE\s+FROM|UPDATE(?:\s+OR\s+\w+)?)`

// writes is such a statement with its table, which may be quoted and follow its schema's name.
var writes = regexp.MustCompile("(?i:" + verb + ")\\s+(?:[\"`\\[]?\\w+[\"`\\]]?\\.)?[\"`\\[]?(\\w+)")

// created is a migration making a table.
var created = regexp.MustCompile("(?i)CREATE\\s+(?:VIRTUAL\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[\"`\\[]?(\\w+)")

// writers are the tables more than one part of Studio writes, with why. Anything may read any table, but
// one writes each, so what a row may hold is said in one place. Triggers in the migrations write tables too,
// and aren't read here. "." is the store itself, and a file outside
// the store is named when the table is one of the store's.
var writers = map[string][]string{
	// Erasing an account spans every part, so the store does it, ending with the account itself and what
	// it changed in the Library everyone shares.
	"accounts":              {".", "accounts"},
	"deleted_accounts":      {".", "accounts"},
	"library_item_versions": {".", "library"},
	"library_items":         {".", "library"},
	// Who an item shows is part of it, so changing a character counts as changing the gallery. Erasing an
	// account clears its count.
	"media_revisions": {".", "characters"},
	// Dream's hold is kept as a runtime setting, and the queue both sets it and reads it in its line. The
	// Library takes its models' old settings into its own records once.
	"studio_settings": {"jobs", "library/modelrecords/take.go", "settings"},
	// A job's results, the run they join and their files are recorded with its end, in one transaction.
	// Dream rates and shows what a card holds in the transaction that decides or reopens the card.
	"media":          {"items", "jobs", "plugins/dream/review/discards.go", "plugins/dream/review/undo.go", "plugins/dream/review/verdict.go"},
	"media_verdicts": {"items", "plugins/dream/review/discards.go", "plugins/dream/review/undo.go", "plugins/dream/review/verdict.go"},
	"sets":           {"items", "jobs"},
	// The same goes for those files. Erasing an account adds those of what a job finished after its gallery went.
	"media_garbage": {".", "items", "jobs"},
	// Reopening a card takes back the character it saved.
	"characters": {"characters", "plugins/dream/review/characters.go"},
	// A comparison takes a job in, and sets a failed attempt's aside as it tries again; a storyboard sets a
	// replaced still's aside. Each does so with its own rows.
	"jobs": {"jobs", "plugins/compare/run.go", "plugins/storyboard/stills.go"},
}

// unnamed is a write that doesn't say which table it is to, as either that or its verb comes from elsewhere.
// It is read in capitals alone, as Studio writes its SQL, since anything else may be prose.
var unnamed = regexp.MustCompile(strings.Join([]string{
	verb + "\\s*[\"`\\[]?(?:\\w+[\"`\\]]?\\.[\"`\\[]?)?[%\x00]",
	// A string that ends there leaves its table to another.
	verb + `\s*$`,
	// One that begins with something else and goes on as a write does.
	`^\s*(?:\x00|%\w)\s*(?:(?:OR\s+\w+\s+)?INTO\s|FROM\s|\S+\s+SET\s)`,
}, "|"))

// joined are the functions that write such a table, each with where the table comes from.
var joined = []string{
	// It renames a model or LoRA wherever Studio names one, which the file and each plugin list.
	"library/references/normalise.go rewrite",
	// Each site to browse keeps what an account hid in a table of its own, which it gives.
	"plugin/hides.go change",
	// A chat's title goes on the media and jobs it made, which it lists beside the statement.
	"plugins/chat/conversations/settings.go retitle",
	// It empties whatever refers to an account, which the schema says.
	"store/erase.go EraseAccount",
	// It clears two tables of the queue's own, which it lists beside the statement.
	"store/jobs/queue.go ClearGroupHold",
}

// written is every one of tables that text names as written. Any other word after a verb is prose.
func written(text string, tables map[string]bool) []string {
	found := []string{}
	for _, m := range writes.FindAllStringSubmatch(text, -1) {
		if table := strings.ToLower(m[1]); tables[table] {
			found = append(found, table)
		}
	}
	return found
}

// statements calls each with every string in n, as it reads once its parts are joined, and the function
// it is in. A NUL stands for a part that isn't written out.
func statements(n ast.Node, in string, each func(in, text string)) {
	ast.Inspect(n, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.FuncDecl:
			in = n.Name.Name
		case *ast.BasicLit:
			if n.Kind == token.STRING {
				text, _ := strconv.Unquote(n.Value)
				each(in, text)
			}
		case *ast.BinaryExpr:
			if n.Op != token.ADD {
				return true
			}
			var join func(ast.Expr) string
			join = func(e ast.Expr) string {
				switch e := e.(type) {
				case *ast.ParenExpr:
					return join(e.X)
				case *ast.BinaryExpr:
					if e.Op == token.ADD {
						return join(e.X) + join(e.Y)
					}
				case *ast.BasicLit:
					if e.Kind == token.STRING {
						text, _ := strconv.Unquote(e.Value)
						return text
					}
				}
				statements(e, in, each)
				return "\x00"
			}
			each(in, join(n))
			return false
		}
		return true
	})
}

func TestStatementsAreReadHoweverTheyAreWritten(t *testing.T) {
	t.Parallel()
	for code, want := range map[string]string{
		`"DELETE FROM jobs"`:                            "jobs",
		`"delete " + "from " + "jobs"`:                  "jobs",
		`"UPDATE OR IGNORE jobs SET a=" + a`:            "jobs",
		`f("INSERT INTO jobs " + g("x")) + "y"`:         "jobs",
		`"UPDATE OR IGNORE " + t`:                       "?",
		`"delete from " + t`:                            "",
		`"Studio could not update this link"`:           "",
		`fmt.Sprintf("Studio could not update %s", t)`:  "",
		`"DELETE " + "FROM " + t`:                       "?",
		`("INSERT OR REPLACE " + "INTO ") + t`:          "?",
		`"SELECT 1; REPLACE INTO " + t + " (a)"`:        "?",
		"`DELETE FROM \"` + t":                          "?",
		`strings.Join([]string{"DELETE FROM", t}, " ")`: "?",
		`strings.Join([]string{"UPDATE", t}, " ")`:      "?",
		`"DELETE FROM main.media"`:                      "media",
		`"DELETE FROM main." + t`:                       "?",
		`"DELETE FROM [media]"`:                         "media",
		"`UPDATE \"main\".\"media\" SET a=1`":           "media",
		`"DELETE FROM [" + t + "]"`:                     "?",
		`verb + " FROM media"`:                          "?",
		`verb + " INTO media VALUES (1)"`:               "?",
		`verb + " media SET a=1"`:                       "?",
		`fmt.Sprintf("%s FROM media", verb)`:            "?",
		`"SELECT " + columns + " FROM media"`:           "",
		`fmt.Sprintf("UPDATE %s SET a=1", t)`:           "?",
		`"INSERT INTO "`:                                "?",
		`"SELECT a FROM " + t`:                          "",
	} {
		e, err := parser.ParseExpr(code)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		statements(e, "", func(_, text string) {
			if unnamed.MatchString(text) {
				got += "?"
			}
			got += strings.Join(written(text, map[string]bool{"jobs": true, "media": true}), " ")
		})
		if got != want {
			t.Errorf("%s writes %q, not %q", code, got, want)
		}
	}
}

func TestEachTableIsWrittenByOnePart(t *testing.T) {
	t.Parallel()
	// Each table's writers: a part, or a plugin or package outside the store, with the file when the
	// table is the store's.
	type write struct{ owner, file string }
	by, joins, read := map[string][]write{}, []string{}, 0
	// Go makes the one that says which migrations have run.
	tables := map[string]bool{"schema_migrations": true}
	sql, err := fs.Glob(os.DirFS("../.."), "internal/*/migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	plugins, err := fs.Glob(os.DirFS("../.."), "internal/plugins/*/migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range append(sql, plugins...) {
		text, err := os.ReadFile(filepath.Join("../..", path))
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range created.FindAllStringSubmatch(string(text), -1) {
			tables[strings.ToLower(m[1])] = true
		}
	}
	err = fs.WalkDir(os.DirFS("../.."), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			// A package named for tests makes what they read as it likes.
			if path != "." && path != "cmd" && path != "internal" && !strings.Contains(path, "/") || strings.HasSuffix(path, "test") {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		read++
		f, err := parser.ParseFile(token.NewFileSet(), filepath.Join("../..", path), nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		file := strings.TrimPrefix(path, "internal/")
		dirs := strings.Split(file, "/")
		w, ours := write{dirs[0], file}, false
		if inside, ok := strings.CutPrefix(file, "store/"); ok {
			w.owner, ours = ".", true
			if part, _, ok := strings.Cut(inside, "/"); ok {
				w.owner = part
			}
		} else if dirs[0] == "plugins" {
			w.owner = strings.Join(dirs[:2], "/")
		}
		statements(f, "", func(in, text string) {
			if unnamed.MatchString(text) {
				joins = append(joins, file+" "+in)
			}
			for _, table := range written(text, tables) {
				if !ours && !slices.Contains(by[table], w) || ours && !slices.ContainsFunc(by[table], func(o write) bool { return o.owner == w.owner }) {
					by[table] = append(by[table], w)
				}
			}
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(by) < 60 || read < 400 {
		t.Fatalf("found writes to only %d tables in %d files", len(by), read)
	}
	slices.Sort(joins)
	for _, in := range slices.Compact(joins) {
		if !slices.Contains(joined, in) {
			t.Errorf("%s writes a table its statement doesn't name. Name it there; if it can't be, add the function to joined, with where the table comes from", in)
		}
	}
	for _, in := range joined {
		if !slices.Contains(joins, in) {
			t.Errorf("%s no longer writes a table its statement doesn't name, so take it out of joined", in)
		}
	}
	for table, writes := range by {
		kept := slices.ContainsFunc(writes, func(w write) bool { return w.owner != "." && slices.Contains(parts, w.owner) })
		names := []string{}
		for _, w := range writes {
			name := w.owner
			if kept && !slices.Contains(parts, name) {
				name = w.file
			}
			if !slices.Contains(names, name) {
				names = append(names, name)
			}
		}
		slices.Sort(names)
		if len(names) > 1 && !slices.Equal(names, writers[table]) {
			t.Errorf("one part writes each table, but %s is written by %q, where writers lists %q. Call its owner's method, or one that takes your transaction; if the write must stay, add the file to writers, with its reason", table, names, writers[table])
		}
		if len(names) == 1 && writers[table] != nil {
			t.Errorf("%s is written by %q alone, so take it out of writers", table, names)
		}
	}
	for table := range writers {
		if by[table] == nil {
			t.Errorf("nothing writes %s", table)
		}
	}
}

// nodes calls each with every node of Studio's Go files, tests included.
func nodes(t *testing.T, each func(path string, f *ast.File, n ast.Node)) {
	t.Helper()
	read := 0
	for _, dir := range []string{"cmd", "internal"} {
		err := fs.WalkDir(os.DirFS("../.."), dir, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") {
				return err
			}
			read++
			f, err := parser.ParseFile(token.NewFileSet(), filepath.Join("../..", path), nil, parser.SkipObjectResolution)
			if err != nil {
				return err
			}
			ast.Inspect(f, func(n ast.Node) bool {
				each(path, f, n)
				return true
			})
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if read < 500 {
		t.Fatalf("read only %d files", read)
	}
}

// The rest of Studio reads and writes through the store's methods or in its transactions, never on
// its connections, so every write outside is one Write counts and times.
func TestOnlyTheStoreUsesItsConnections(t *testing.T) {
	t.Parallel()
	nodes(t, func(path string, _ *ast.File, n ast.Node) {
		if strings.HasPrefix(path, "internal/store/") || path == "internal/testsqlite/template.go" {
			return
		}
		if s, ok := n.(*ast.SelectorExpr); ok && (s.Sel.Name == "ReadDB" || s.Sel.Name == "WriteDB") {
			t.Errorf("%s uses the store's %s", path, s.Sel.Name)
		}
	})
}

// items.Store.Rows runs whatever query it is given, and is there for listing alone: anyone else asks
// items or listing for what they want, so how items are found is said in those two.
func TestOnlyListingRunsItsOwnQueriesForItems(t *testing.T) {
	t.Parallel()
	const items = "github.com/maxexcloo/studio/internal/store/items"
	runs := 0
	nodes(t, func(path string, f *ast.File, n ast.Node) {
		// Rows is a common name, so it counts where it is called, or taken from what is named for items.
		call, called := n.(*ast.CallExpr)
		if called {
			n = call.Fun
		}
		s, ok := n.(*ast.SelectorExpr)
		if !ok || s.Sel.Name != "Rows" || strings.HasPrefix(path, "internal/store/items/") {
			return
		}
		from := ""
		switch x := s.X.(type) {
		case *ast.Ident:
			from = x.Name
			// Another package's Rows, as in fleet.Rows, isn't the store's.
			if slices.ContainsFunc(f.Imports, func(i *ast.ImportSpec) bool {
				at, _ := strconv.Unquote(i.Path.Value)
				name := at[strings.LastIndex(at, "/")+1:]
				if i.Name != nil {
					name = i.Name.Name
				}
				return name == from && at != items
			}) {
				return
			}
		case *ast.SelectorExpr:
			from = x.Sel.Name
		}
		if !called && !strings.EqualFold(from, "items") {
			return
		}
		if strings.HasPrefix(path, "internal/store/listing/") {
			runs++
			return
		}
		t.Errorf("%s runs its own query for items", path)
	})
	if runs == 0 {
		t.Error("listing no longer uses items.Store.Rows, so it need not be exported")
	}
}
