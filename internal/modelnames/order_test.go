package modelnames

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Radiance's client and all above it name models, so this imports only the records a name is read from.
func TestNamesNeedOnlyRecords(t *testing.T) {
	t.Parallel()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range files {
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, spec := range f.Imports {
			if name, _ := strconv.Unquote(spec.Path.Value); strings.HasPrefix(name, "github.com/maxexcloo/studio/") &&
				!slices.Contains([]string{"github.com/maxexcloo/studio/internal/store/models", "github.com/maxexcloo/studio/internal/store/provenance"}, name) {
				t.Errorf("%s imports %s, and a name needs only the records it is read from", path, name)
			}
		}
	}
}
