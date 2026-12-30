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
var parts = []string{"database", "provenance", "models", "accounts", "characters", "settings", "items", "listing", "jobs", "statistics", "."}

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
const verb = `(?i:\b(?:(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO|DELETE\s+FROM|UPDATE(?:\s+OR\s+\w+)?))`

// writes is such a statement with its table, which may be quoted and follow its schema's name.
var writes = regexp.MustCompile(verb + "\\s+(?:[\"`\\[]?\\w+[\"`\\]]?\\.)?[\"`\\[]?(\\w+)")

// writers are the tables more than one part of Studio writes, with why. Anything may read any table, but
// one writes each, so what a row may hold is said in one place. "." is the store itself, and a file outside
// the store is named when the table is one of the store's.
var writers = map[string][]string{
	// Erasing an account spans every part, so the store does it, ending with the account itself and what
	// it changed in the Library everyone shares.
	"accounts":              {".", "accounts"},
	"deleted_accounts":      {".", "accounts"},
	"library_item_versions": {".", "library"},
	"library_items":         {".", "library"},
	// Who an item shows is part of it, so changing a character counts as changing the gallery.
	"media_revisions": {".", "characters"},
	// Dream's hold is kept as a runtime setting, and the queue both sets it and reads it in its line. The
	// Library takes its models' old settings into its own records once.
	"studio_settings": {"jobs", "library/models.go", "settings"},
	// A job's results, the run they join and their files are recorded with its end, in one transaction.
	// Dream rates and shows what a card holds in the transaction that decides or reopens the card.
	"media":          {"items", "jobs", "plugins/dream/review/discards.go", "plugins/dream/review/undo.go", "plugins/dream/review/verdict.go"},
	"media_verdicts": {"items", "plugins/dream/review/discards.go", "plugins/dream/review/undo.go", "plugins/dream/review/verdict.go"},
	"sets":           {"items", "jobs"},
	// The same goes for those files. Erasing an account adds those of what a job finished after its gallery went.
	"media_garbage": {".", "items", "jobs"},
	// Reopening a card takes back the character it saved.
	"characters": {"characters", "plugins/dream/review/characters.go"},
	// A comparison takes a job in and a storyboard sets a replaced still's job aside, with their own rows.
	"jobs": {"jobs", "plugins/compare/run.go", "plugins/storyboard/stills.go"},
}

// unnamed is a write that doesn't say which table it is to, as either that or its verb comes from elsewhere.
var unnamed = regexp.MustCompile(strings.Join([]string{
	verb + "\\s*[\"`\\[]?(?:\\w+[\"`\\]]?\\.[\"`\\[]?)?[%\x00]",
	// A string that ends there leaves its table to another. In capitals, as here, it isn't prose.
	`\b(?:(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO|DELETE\s+FROM|UPDATE(?:\s+OR\s+\w+)?)\s*$`,
	// One that begins with something else and goes on as a write does.
	`^\s*(?:\x00|%\w)\s*(?:(?:OR\s+\w+\s+)?INTO\s|FROM\s|\S+\s+SET\s)`,
}, "|"))

// joined are the functions that write such a table, each with where the table comes from.
var joined = []string{
	// It renames a model or LoRA wherever Studio names one, which the file lists.
	"library/names/normalise.go rewrite",
	// Each site to browse keeps what an account hid in a table of its own, which it gives.
	"plugin/hides.go change",
	// A chat's title goes on the media and jobs it made, which it lists beside the statement.
	"plugins/chat/conversations/settings.go retitle",
	// It empties whatever refers to an account, which the schema says.
	"store/erase.go EraseAccount",
	// It clears two tables of the queue's own, which it lists beside the statement.
	"store/jobs/queue.go ClearGroupHold",
}

// written is every table text names as written.
func written(text string) []string {
	tables := []string{}
	for _, m := range writes.FindAllStringSubmatch(text, -1) {
		// An upsert's DO UPDATE SET names no table, nor do an UPDATE OR and a schema whose table is joined on.
		if table := strings.ToLower(m[1]); !slices.Contains([]string{"set", "or", "main"}, table) {
			tables = append(tables, table)
		}
	}
	return tables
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
		`"delete from " + t`:                            "?",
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
			got += strings.Join(written(text), " ")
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
	err := fs.WalkDir(os.DirFS("../.."), ".", func(path string, entry fs.DirEntry, err error) error {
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
			for _, table := range written(text) {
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
	if joins = slices.Compact(joins); !slices.Equal(joins, joined) {
		t.Errorf("a table is written without its statement naming it in %q, not in %q", joins, joined)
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
			t.Errorf("%q all write %s, which only %q may", names, table, writers[table])
		}
		if len(names) == 1 && writers[table] != nil {
			t.Errorf("%s is written by %q alone, no longer by %q", table, names, writers[table])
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
