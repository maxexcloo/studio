package library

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

// parts are Library's packages in the order they may import one another, each only those before it. The root,
// which wires them, may import any, and test helpers what they need, though no shipped code imports those.
// None imports a plugin.
var parts = []string{"migrations", "writer", "records", "references", "core", "guides", "templates", "modelrecords", "loras", "recipes", "preparing", "fleet", "details", "files", "collections"}

// open are the parts the rest of Studio may import beside the root. The others are Library's own.
var open = []string{"records", "guides", "templates", "modelrecords", "loras", "recipes"}

// barred is what writer may not import, nor anything below it, so what text models are told can be lifted out
// of Library whole: any other part, all of the store, routes and jobs.
var barred = []string{root, "database/sql", "net/http", module + "/internal/plugin", module + "/internal/queue", module + "/internal/store"}

const (
	module = "github.com/maxexcloo/studio"
	root   = module + "/internal/library"
	helper = "librarytest"
)

// imports calls each with every Go file under dir but Library's test helpers, and what it imports.
func imports(t *testing.T, dir string, each func(path string, names []string)) {
	t.Helper()
	if err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() == helper {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		var names []string
		for _, spec := range f.Imports {
			name, _ := strconv.Unquote(spec.Path.Value)
			names = append(names, name)
		}
		each(filepath.ToSlash(path), names)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPartsImportOnlyThoseBefore(t *testing.T) {
	t.Parallel()
	seen := map[string]bool{}
	imports(t, ".", func(path string, names []string) {
		dir, at := filepath.ToSlash(filepath.Dir(path)), len(parts)
		if dir != "." {
			seen[dir] = true
			if at = slices.Index(parts, dir); at < 0 {
				t.Errorf("%s is in no part listed here", path)
				return
			}
		}
		if strings.HasSuffix(path, "_test.go") {
			return
		}
		for _, name := range names {
			if dir == "writer" && slices.ContainsFunc(barred, func(path string) bool { return name == path || strings.HasPrefix(name, path+"/") }) {
				t.Errorf("%s imports %s, which what text models are told goes without", path, name)
			}
			if name == root {
				t.Errorf("%s imports the root", path)
			} else if strings.HasPrefix(name, module+"/internal/plugins/") {
				t.Errorf("%s imports %s, and Library works without any plugin", path, name)
			} else if part, ok := strings.CutPrefix(name, root+"/"); ok && !slices.Contains(parts[:at], part) {
				t.Errorf("%s imports %s, which is no part before it", path, part)
			}
		}
	})
	for _, part := range parts {
		if !seen[part] {
			t.Errorf("%s is listed here but isn't there", part)
		}
	}
}

func TestTheRestOfStudioUsesOnlyOpenParts(t *testing.T) {
	t.Parallel()
	used := map[string]bool{}
	for _, dir := range []string{"../../cmd", ".."} {
		imports(t, dir, func(path string, names []string) {
			if strings.HasPrefix(path, "../library/") {
				return
			}
			for _, name := range names {
				if part, ok := strings.CutPrefix(name, root+"/"); ok && !slices.Contains(open, part) && (part != helper || !strings.HasSuffix(path, "_test.go")) {
					t.Errorf("%s imports %s, which is Library's own", path, part)
				} else if ok && !strings.HasSuffix(path, "_test.go") {
					used[part] = true
				}
			}
		})
	}
	for _, part := range open {
		if !used[part] {
			t.Errorf("%s is open but nothing outside Library uses it", part)
		}
	}
}
