package queue_test

import (
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The queue's parts import only those before them here, so each is read and tested without the rest;
// "." is the queue itself. A new part takes its place in this list.
var parts = []string{"fleet", "failures", "capability", "jobrequest", "prompthistory", "rewrites", ".", "provider"}

func TestPartsImportOnlyThoseBeforeThem(t *testing.T) {
	const queue = "github.com/maxexcloo/studio/internal/queue"
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.IsDir() && entry.Name() != "testdata" && !slices.Contains(parts, entry.Name()) {
			t.Errorf("%s has no place among the queue's parts", entry.Name())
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
				other, ok := strings.CutPrefix(path, queue)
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
