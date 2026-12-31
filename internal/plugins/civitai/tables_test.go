package civitai

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Each of the plugin's tables is read and written by the part that owns it; the others ask that part.
func TestEachTableIsOnePartsOwn(t *testing.T) {
	t.Parallel()
	table := regexp.MustCompile(`(?i)\b(?:INTO|FROM|UPDATE|JOIN)\s+(civitai_\w+)`)
	owners, read := map[string][]string{}, 0
	err := fs.WalkDir(os.DirFS("."), ".", func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			// A package named for tests makes what they read as it likes.
			if strings.HasSuffix(file, "test") {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(file, ".go") || strings.HasSuffix(file, "_test.go") {
			return nil
		}
		read++
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if s, ok := n.(*ast.BasicLit); ok && s.Kind == token.STRING {
				text, _ := strconv.Unquote(s.Value)
				for _, m := range table.FindAllStringSubmatch(text, -1) {
					if part := path.Dir(file); !slices.Contains(owners[m[1]], part) {
						owners[m[1]] = append(owners[m[1]], part)
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if read < 30 || len(owners) < 7 {
		t.Fatalf("found %d tables in %d files", len(owners), read)
	}
	for name, parts := range owners {
		if len(parts) > 1 {
			t.Errorf("%s is read or written by %q. Call its owner's function, one that takes your transaction if need be", name, parts)
		}
	}
}
