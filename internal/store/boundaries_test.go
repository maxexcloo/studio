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

// writes is a statement that adds to, changes or takes from a table.
var writes = regexp.MustCompile(`(?i)\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM|UPDATE(?:\s+OR\s+\w+)?)\s+(\w+)`)

// writers are the tables more than one part writes, with why. Any part may read any table, but one
// part writes each, so what a row may hold is said in one place.
var writers = map[string][]string{
	// Erasing an account spans every part, so the store does it, ending with the account itself.
	"accounts":         {"accounts", "."},
	"deleted_accounts": {"accounts", "."},
	// Who an item shows is part of it, so changing a character counts as changing the gallery.
	"media_revisions": {"characters", "."},
	// Dream's hold is kept as a runtime setting, and the queue both sets it and reads it in its line.
	"studio_settings": {"settings", "jobs"},
	// A job's results, the run they join and their files are recorded with its end, in one transaction.
	"media": {"items", "jobs"},
	"sets":  {"items", "jobs"},
	// The same goes for those files. Erasing an account adds those of what a job finished after its gallery went.
	"media_garbage": {"items", "jobs", "."},
}

// unnamed is a write whose table is joined on, so the statement doesn't say which it is.
var unnamed = regexp.MustCompile("(?i)\\b(?:(?:INSERT\\s+(?:OR\\s+\\w+\\s+)?|REPLACE\\s+)INTO|DELETE\\s+FROM|UPDATE(?:\\s+OR\\s+\\w+)?)(?:\\s*[%\"`\x00]|\\s+$)")

// joined are the functions that write such a table, each with where the table comes from.
var joined = []string{
	// It clears two tables of the queue's own, which it lists beside the statement.
	"ClearGroupHold",
	// It empties whatever refers to an account, which the schema says.
	"EraseAccount",
}

// written is every table text names as written.
func written(text string) []string {
	tables := []string{}
	for _, m := range writes.FindAllStringSubmatch(text, -1) {
		// An upsert's DO UPDATE SET names no table, nor does an UPDATE OR whose table is joined on.
		if table := strings.ToLower(m[1]); table != "set" && table != "or" {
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
		`"DELETE FROM jobs"`:                     "jobs",
		`"delete " + "from " + "jobs"`:           "jobs",
		`"UPDATE OR IGNORE jobs SET a=" + a`:     "jobs",
		`f("INSERT INTO jobs " + g("x")) + "y"`:  "jobs",
		`"UPDATE OR IGNORE " + t`:                "?",
		`"delete from " + t`:                     "?",
		`"DELETE " + "FROM " + t`:                "?",
		`("INSERT OR REPLACE " + "INTO ") + t`:   "?",
		`"SELECT 1; REPLACE INTO " + t + " (a)"`: "?",
		"`DELETE FROM \"` + t":                   "?",
		`fmt.Sprintf("UPDATE %s SET a=1", t)`:    "?",
		`"INSERT INTO "`:                         "?",
		`"SELECT a FROM " + t`:                   "",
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
	by, joins := map[string][]string{}, []string{}
	for _, part := range parts {
		files, err := filepath.Glob(filepath.Join(part, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.SkipObjectResolution)
			if err != nil {
				t.Fatal(err)
			}
			statements(f, "", func(in, text string) {
				if unnamed.MatchString(text) {
					joins = append(joins, in)
					if !slices.Contains(joined, in) {
						t.Errorf("%s: %s writes a table its statement doesn't name", file, in)
					}
				}
				for _, table := range written(text) {
					if !slices.Contains(by[table], part) {
						by[table] = append(by[table], part)
					}
				}
			})
		}
	}
	if len(by) < 20 {
		t.Fatalf("found writes to only %d tables", len(by))
	}
	if slices.Sort(joins); !slices.Equal(joins, joined) {
		t.Errorf("tables are joined on in %v, not %v", joins, joined)
	}
	for table, parts := range by {
		if len(parts) > 1 && !slices.Equal(parts, writers[table]) {
			t.Errorf("%v all write %s, which only %v may", parts, table, writers[table])
		}
	}
	for table, parts := range writers {
		if !slices.Equal(parts, by[table]) {
			t.Errorf("%s is written by %v, no longer by %v", table, by[table], parts)
		}
	}
}

// The rest of Studio reads and writes through the store's methods or in its transactions, never on
// its connections, so every write outside is one Write counts and times.
func TestOnlyTheStoreUsesItsConnections(t *testing.T) {
	t.Parallel()
	read := 0
	for _, dir := range []string{"../../cmd", "../../internal"} {
		err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() && path == filepath.Join("..", "..", "internal", "store") {
				return filepath.SkipDir
			}
			if entry.IsDir() || filepath.Ext(path) != ".go" || path == filepath.Join("..", "..", "internal", "testsqlite", "template.go") {
				return nil
			}
			read++
			f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
			if err != nil {
				return err
			}
			ast.Inspect(f, func(n ast.Node) bool {
				if s, ok := n.(*ast.SelectorExpr); ok && (s.Sel.Name == "ReadDB" || s.Sel.Name == "WriteDB") {
					t.Errorf("%s uses the store's %s", path, s.Sel.Name)
				}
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
