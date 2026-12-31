package internal_test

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

const module = "github.com/maxexcloo/studio/"

// low are the packages much of Studio stands on, with all of Studio each may import, so none comes to know what
// is above it. A package under one keeps to the same.
var low = map[string][]string{
	"modelnames": {"internal/store/models"},
	"radiance":   {"internal/modelnames", "internal/store/accounts", "internal/store/models", "internal/store/provenance", "internal/store/statistics", "internal/wording"},
	"upkeep":     {"internal/llm/asking", "internal/modelnames", "internal/radiance"},
	"wording":    {},
}

// silent are those of them that ask no server and read no database of their own.
var silent = []string{"modelnames", "wording"}

func TestLowPackagesKeepToWhatIsBelowThem(t *testing.T) {
	t.Parallel()
	for dir, may := range low {
		if err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
			if err != nil {
				return err
			}
			for _, spec := range f.Imports {
				name, _ := strconv.Unquote(spec.Path.Value)
				if ours, ok := strings.CutPrefix(name, module); ok && !slices.Contains(may, ours) && !strings.HasPrefix(ours, "internal/"+dir+"/") {
					t.Errorf("%s imports %s, which %s does without", path, ours, dir)
				}
				if slices.Contains(silent, dir) && slices.Contains([]string{"database/sql", "net/http"}, name) {
					t.Errorf("%s imports %s, and %s asks nothing itself", path, name, dir)
				}
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
}
