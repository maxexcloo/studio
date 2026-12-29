package plugin_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// A plugin and the packages under it reach another only through the slots in Services, never by importing
// it; its tests may, and so may a package of test helpers, named for that (dreamtest).
func TestPluginsImportNoOtherPlugin(t *testing.T) {
	root := filepath.Join("..", "plugins")
	var files []string
	if err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && filepath.Dir(path) != root && strings.HasSuffix(path, ".go") {
			files = append(files, path)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") || strings.HasSuffix(filepath.Dir(file), "test") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		inside, err := filepath.Rel(root, file)
		if err != nil {
			t.Fatal(err)
		}
		own, _, _ := strings.Cut(filepath.ToSlash(inside), "/")
		for _, spec := range f.Imports {
			path, _ := strconv.Unquote(spec.Path.Value)
			if other, ok := strings.CutPrefix(path, "github.com/maxexcloo/studio/internal/plugins/"); ok {
				if other, _, _ = strings.Cut(other, "/"); other != own {
					t.Errorf("%s imports the %s plugin", file, other)
				}
			}
		}
	}
}
