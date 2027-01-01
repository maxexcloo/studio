package llm_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const module = "github.com/maxexcloo/studio/internal/"

// parts are the packages all language-model work belongs in, in the order they may import one another, each only
// those before it.
var parts = []string{"asking", "choosing", "h3", "prompts", "target", "taste", "ideas", "motion", "rewriting", "seeing", "suggesting", "naming", "conversing"}

// below is all else of Studio a part may import. So none knows a plugin, a queue, a route or a tool, and what
// one needs of those it is handed.
var below = []string{"modelnames", "radiance", "remote", "store/accounts", "store/items", "store/listing", "store/models", "store/provenance", "store/settings", "store/statistics", "wording"}

// carriers send what the tree has made ready, over a connection of their own.
var carriers = []string{"plugins/cloud"}

// files calls each with every Go file under dir that ships.
func files(t *testing.T, dir string, each func(path string, f *ast.File)) {
	t.Helper()
	if err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() != "." && d.Name() != ".." && (strings.HasSuffix(d.Name(), "test") || d.Name() == "radiancefake") {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		each(filepath.ToSlash(path), f)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPartsImportOnlyWhatIsBelowThem(t *testing.T) {
	t.Parallel()
	seen := map[string]bool{}
	files(t, ".", func(path string, f *ast.File) {
		part, _, _ := strings.Cut(path, "/")
		at := slices.Index(parts, part)
		if at < 0 {
			t.Errorf("%s is in no part listed here", path)
			return
		}
		seen[part] = true
		for _, spec := range f.Imports {
			name, _ := strconv.Unquote(spec.Path.Value)
			name, ours := strings.CutPrefix(name, module)
			if !ours || slices.Contains(below, name) {
				continue
			}
			if other, ok := strings.CutPrefix(name, "llm/"); !ok || !slices.ContainsFunc(parts[:at+1], func(p string) bool { return other == p && p != part || strings.HasPrefix(other, p+"/") }) {
				t.Errorf("%s imports %s, which %s may not know of", path, name, part)
			}
		}
	})
	for _, part := range parts {
		if !seen[part] {
			t.Errorf("%s is listed here but isn't there", part)
		}
	}
}

// instructs reports whether a message tells a model what to do. Any other alone is a line of a chat's thread,
// which Chat keeps.
func instructs(message *ast.CompositeLit) bool {
	return slices.ContainsFunc(message.Elts, func(e ast.Expr) bool {
		field, ok := e.(*ast.KeyValueExpr)
		if !ok {
			return false
		}
		role, ok := field.Value.(*ast.BasicLit)
		return ok && role.Value == `"system"`
	})
}

// called is the name of the function or method a call is to, whatever it belongs to.
func called(call *ast.CallExpr) string {
	of := call.Fun
	if generic, ok := of.(*ast.IndexExpr); ok {
		of = generic.X
	}
	switch of := of.(type) {
	case *ast.Ident:
		return of.Name
	case *ast.SelectorExpr:
		return of.Sel.Name
	}
	return ""
}

// writes reports whether a file words messages for a text model, or asks one, be it through the
// prompts' Written, WriteAs or the assistant's Write, which alone of that name take three and five values, or down
// choosing's order of models (InOrder).
func writes(f *ast.File) bool {
	found := false
	is := func(n ast.Node, pkg string, names ...string) bool {
		s, ok := n.(*ast.SelectorExpr)
		if !ok {
			return false
		}
		x, ok := s.X.(*ast.Ident)
		return ok && x.Name == pkg && slices.Contains(names, s.Sel.Name)
	}
	ast.Inspect(f, func(n ast.Node) bool {
		if c, ok := n.(*ast.CompositeLit); ok && len(c.Elts) > 0 {
			list, ok := c.Type.(*ast.ArrayType)
			found = found || ok && is(list.Elt, "radiance", "ChatMessage") || is(c.Type, "radiance", "ChatMessage") && instructs(c)
		}
		if call, ok := n.(*ast.CallExpr); ok {
			found = found || slices.Contains([]string{"AskCloud", "AskVision", "AsPreset", "WriteAs", "InOrder"}, called(call)) || called(call) == "Write" && len(call.Args) == 5 || called(call) == "Written" && len(call.Args) == 3
		}
		found = found || is(n, "asking", "Ask", "See", "Write") || is(n, "radiance", "ChatSettings")
		return !found
	})
	return found
}

func TestOnlyTheTreeWritesToTextModels(t *testing.T) {
	t.Parallel()
	for _, dir := range []string{"../../cmd", ".."} {
		files(t, dir, func(path string, f *ast.File) {
			path = strings.TrimPrefix(path, "../")
			if strings.HasPrefix(path, "llm/") || strings.HasPrefix(path, "radiance/") || slices.ContainsFunc(carriers, func(dir string) bool { return strings.HasPrefix(path, dir+"/") }) {
				return
			}
			if writes(f) {
				t.Errorf("%s writes to a text model, which belongs in internal/llm", path)
			}
		})
	}
}
