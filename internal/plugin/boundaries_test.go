package plugin_test

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// A plugin reaches another only through the slots in Services, never by importing it; its tests may.
func TestPluginsImportNoOtherPlugin(t *testing.T) {
	files, err := filepath.Glob("../plugins/*/*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		own := filepath.Base(filepath.Dir(file))
		for _, spec := range f.Imports {
			path, _ := strconv.Unquote(spec.Path.Value)
			if other, ok := strings.CutPrefix(path, "github.com/maxexcloo/studio/internal/plugins/"); ok && other != own {
				t.Errorf("%s imports the %s plugin", file, other)
			}
		}
	}
}
