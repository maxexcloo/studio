package gallery

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The gallery reads and changes what is already made, so it stands without the queue that makes it:
// nothing it imports, however far down, may import the queue.
func TestTheGalleryStandsWithoutTheQueue(t *testing.T) {
	t.Parallel()
	const module, queue = "github.com/maxexcloo/studio/", "internal/queue"
	// by is what first imported each of Studio's packages found.
	by := map[string]string{"internal/gallery": ""}
	for next := []string{"internal/gallery"}; len(next) > 0; next = next[1:] {
		files, err := filepath.Glob(filepath.Join("../..", next[0], "*.go"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s: %d files, %v", next[0], len(files), err)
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
				name, ours := strings.CutPrefix(path, module)
				if _, found := by[name]; !ours || found {
					continue
				}
				by[name] = next[0]
				next = append(next, name)
			}
		}
	}
	if _, found := by[queue]; found {
		chain := queue
		for at := by[queue]; at != ""; at = by[at] {
			chain = at + " → " + chain
		}
		t.Errorf("the gallery imports the queue: %s", chain)
	}
	if len(by) == 1 {
		t.Error("found none of Studio's packages under the gallery")
	}
}
