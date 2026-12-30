package chat

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// parts are Chat's packages in the order they may import one another, each only those before it. The
// root, which wires them, may import any, and test helpers what they need, though no shipped code
// imports those.
var parts = []string{"wire/chat", "migrations", "files", "conversations", "presets", "calls", "origin", "promptlist", "writer", "briefing", "answering", "runner", "turn"}

// models are the parts that tell text models what to do and call them, and the prompts they work on, with all of
// Chat each may import. None may know Chat's storage, tools or turns, so they can be lifted out of Chat whole.
var models = map[string][]string{"promptlist": {"wire/chat"}, "writer": {"wire/chat", "promptlist"}, "briefing": {"wire/chat", "promptlist"}, "answering": {"wire/chat"}}

func TestPartsImportOnlyThoseBefore(t *testing.T) {
	t.Parallel()
	const root = "github.com/maxexcloo/studio/internal/plugins/chat"
	seen := map[string]bool{}
	if err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		dir := filepath.ToSlash(filepath.Dir(path))
		if err != nil || d.IsDir() || strings.HasPrefix(dir, "chattest") || !strings.HasSuffix(path, ".go") {
			return err
		}
		at := len(parts)
		if dir != "." {
			seen[dir] = true
			if at = slices.Index(parts, dir); at < 0 {
				t.Errorf("%s is in no part listed here", path)
				return nil
			}
		}
		if strings.HasSuffix(path, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range f.Imports {
			name, _ := strconv.Unquote(spec.Path.Value)
			if name == root {
				t.Errorf("%s imports the root", path)
			} else if part, ok := strings.CutPrefix(name, root+"/"); ok && !slices.Contains(parts[:at], part) {
				t.Errorf("%s imports %s, which is no part before it", path, part)
			} else if may, apart := models[dir]; ok && apart && !slices.Contains(may, part) {
				t.Errorf("%s imports %s, which would tie its models' work to the rest of Chat", path, part)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, part := range parts {
		if !seen[part] {
			t.Errorf("%s is listed here but isn't there", part)
		}
	}
}
