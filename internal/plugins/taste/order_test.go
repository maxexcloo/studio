package taste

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

// parts are Taste's packages in the order they may import one another, each only those before it. The
// root, which wires them, may import any, and test helpers what they need, though no shipped code
// imports those.
var parts = []string{"migrations", "phrases", "writer", "preferences", "learnt", "tidy", "promptideas", "profile"}

// models are the parts a text model's work is in, with all of Taste each may import. barred is what none of
// them may, nor anything below it, so they know nothing of storage, routes or jobs and can be lifted out of
// Taste whole. spared is what they may of it: the words and rules of taste, which read text alone.
var (
	models = map[string][]string{"phrases": {}, "writer": {"phrases"}}
	barred = []string{"database/sql", "net/http", module + "/internal/plugin", module + "/internal/queue", module + "/internal/store/database"}
	spared = []string{module + "/internal/plugin/taste"}
)

const module = "github.com/maxexcloo/studio"

func TestPartsImportOnlyThoseBefore(t *testing.T) {
	t.Parallel()
	const root = module + "/internal/plugins/taste"
	seen := map[string]bool{}
	if err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		dir := filepath.ToSlash(filepath.Dir(path))
		if err != nil || d.IsDir() || strings.HasPrefix(dir, "tastetest") || !strings.HasSuffix(path, ".go") {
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
			if _, apart := models[dir]; apart && !slices.Contains(spared, name) && slices.ContainsFunc(barred, func(path string) bool { return name == path || strings.HasPrefix(name, path+"/") }) {
				t.Errorf("%s imports %s, which a text model's work goes without", path, name)
			}
			if name == root {
				t.Errorf("%s imports the root", path)
			} else if part, ok := strings.CutPrefix(name, root+"/"); ok && !slices.Contains(parts[:at], part) {
				t.Errorf("%s imports %s, which is no part before it", path, part)
			} else if may, apart := models[dir]; ok && apart && !slices.Contains(may, part) {
				t.Errorf("%s imports %s, which would tie its models' work to the rest of Taste", path, part)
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
