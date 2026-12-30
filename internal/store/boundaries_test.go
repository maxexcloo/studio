package store_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The store's parts import only those before them here, so each is read and tested without the rest;
// "." is the store itself, which opens them. A new part takes its place in this list.
var parts = []string{"database", "provenance", "."}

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
