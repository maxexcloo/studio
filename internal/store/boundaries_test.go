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
var parts = []string{"database", "provenance", "models", "."}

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

// shared are the tables more than one part writes, with why. Any part may read any table, but one
// part writes each, so what a row may hold is said in one place.
var shared = map[string][]string{}

// unnamed is a write whose table is joined on, so the literal doesn't say which it is.
var unnamed = regexp.MustCompile("(?:INTO|DELETE\\s+FROM|UPDATE)\\s*[%\"`]")

// joined are the functions that write such a table, each with where the table comes from.
var joined = []string{
	// It clears two tables of the queue's own, which it lists beside the statement.
	"ClearGroupHold",
	// It empties whatever refers to an account, which the schema says.
	"EraseAccount",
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
			in := ""
			ast.Inspect(f, func(n ast.Node) bool {
				if f, ok := n.(*ast.FuncDecl); ok {
					in = f.Name.Name
				}
				text, ok := n.(*ast.BasicLit)
				if !ok || text.Kind != token.STRING {
					return true
				}
				if unnamed.MatchString(text.Value) {
					joins = append(joins, in)
					if !slices.Contains(joined, in) {
						t.Errorf("%s: %s writes a table its statement doesn't name", file, in)
					}
				}
				for _, m := range writes.FindAllStringSubmatch(text.Value, -1) {
					// An upsert's DO UPDATE SET names no table.
					if table := strings.ToLower(m[1]); table != "set" && !slices.Contains(by[table], part) {
						by[table] = append(by[table], part)
					}
				}
				return true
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
		if len(parts) > 1 && !slices.Equal(parts, shared[table]) {
			t.Errorf("%v all write %s, which only %v may", parts, table, shared[table])
		}
	}
	for table, parts := range shared {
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
