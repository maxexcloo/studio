package httpapi

import (
	"context"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// parts are the API's packages in the order they may import one another, each only those before it. The root,
// which joins them, may import any, and nothing else in Studio does, but that the commands hand in their
// appsettings.Settings. None imports a plugin.
var parts = []string{"core", "serving", "signin", "gallery", "mediafiles", "generate", "activity", "people", "appsettings", "personal", "monitoring"}

const (
	module = "github.com/maxexcloo/studio"
	root   = module + "/internal/httpapi"
	helper = "apitest"
)

// imports calls each with every Go file that ships under dir and what it imports, leaving out the test helpers.
func imports(t *testing.T, dir string, each func(path string, names []string)) {
	t.Helper()
	if err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() == helper {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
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
		for _, name := range names {
			if name == root || name == root+"/"+helper {
				t.Errorf("%s imports %s", path, name)
			} else if name == module+"/internal/plugins" || strings.HasPrefix(name, module+"/internal/plugins/") {
				t.Errorf("%s imports %s, and the API serves whichever plugins are on", path, name)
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

func TestTheRestOfStudioUsesOnlyTheWholeAPI(t *testing.T) {
	t.Parallel()
	for _, dir := range []string{"../../cmd", ".."} {
		imports(t, dir, func(path string, names []string) {
			for _, name := range names {
				if part, ok := strings.CutPrefix(name, root+"/"); ok && !strings.HasPrefix(path, "../httpapi/") && !(dir == "../../cmd" && part == "appsettings") {
					t.Errorf("%s imports %s, which is the API's own", path, part)
				}
			}
		})
	}
}

// A name two parts gave a tool would leave one of them out without a word.
func TestEachToolHasOnePart(t *testing.T) {
	t.Parallel()
	some := func(context.Context, accounts.Account, plugin.BenchmarkQuery) (any, error) { return nil, nil }
	on := plugin.Services{Enabled: func(string) bool { return true }, Admin: &plugin.Admin{Benchmarks: some}}
	total := 0
	for _, tools := range partTools {
		total += len(tools(on))
	}
	if all := len(Tools(on)); all != total {
		t.Errorf("the parts have %d tools, of which Studio offers %d", total, all)
	}
}
