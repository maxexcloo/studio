package internal_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// Every package says what it is for in an opening comment, which is how its place is found.
func TestEveryPackageHasAnOpeningComment(t *testing.T) {
	t.Parallel()
	said := map[string]bool{}
	for _, root := range []string{".", "../cmd"} {
		if err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.PackageClauseOnly|parser.ParseComments)
			if err != nil {
				return err
			}
			opening := "Package " + f.Name.Name + " "
			if f.Name.Name == "main" {
				opening = "Command " + filepath.Base(filepath.Dir(path)) + " "
			}
			dir := filepath.Dir(path)
			said[dir] = said[dir] || strings.HasPrefix(f.Doc.Text(), opening)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if len(said) == 0 {
		t.Fatal("found no packages")
	}
	for dir, ok := range said {
		if !ok {
			t.Errorf("%s has no comment opening with what the package is for", filepath.Join("internal", dir))
		}
	}
}
