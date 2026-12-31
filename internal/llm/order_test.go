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
var parts = []string{"asking", "choosing"}

// below is all else of Studio a part may import. So none knows a plugin, a queue, a route or a tool, and what
// one needs of those it is handed.
var below = []string{"modelnames", "radiance", "remote", "store/accounts", "store/models", "store/settings", "store/statistics", "wording"}

// outside are the files beyond the tree that still write to a text model, with what each asks for and the job it
// will move here under (#5555, wave 4). Nothing may be added: such work begins in the tree. One that has moved is
// taken off, as a file listed for nothing fails the test.
var outside = map[string]string{
	"assistant/animate.go":               "a clip's prompt from its picture, for motion",
	"assistant/assistant.go":             "a rewrite of a prompt, for rewriting",
	"assistant/change.go":                "a change to a generation, for rewriting",
	"assistant/character.go":             "a character, for ideas",
	"assistant/guide.go":                 "a prompting guide drafted from a model's page, for rewriting",
	"assistant/inspect.go":               "what is asked of a picture, for seeing",
	"assistant/loras.go":                 "which LoRAs suit a prompt, for suggesting",
	"assistant/models.go":                "whether Radiance or the cloud is asked, for choosing",
	"assistant/moodboard.go":             "what a board's pictures share, for seeing",
	"assistant/next_steps.go":            "what to make next from an item, for suggesting",
	"assistant/parts.go":                 "a long clip's parts, for motion",
	"assistant/recreate.go":              "a prompt read from a picture, for seeing",
	"assistant/reply.go":                 "a rewrite, and the order models are tried in, for rewriting and choosing",
	"assistant/shots.go":                 "a storyboard, for motion",
	"assistant/together.go":              "a run's prompts rewritten together, for rewriting",
	"benchmark/mediabench.go":            "a score of a picture, for seeing",
	"gallery/character.go":               "whether a picture shows a character as its card asks, for seeing",
	"gallery/gallery.go":                 "a caption and an outline, for seeing and naming",
	"ideas/compile.go":                   "a prompt from an idea, for ideas",
	"ideas/digest.go":                    "what recent work repeats, for ideas",
	"ideas/ideas.go":                     "ideas, for ideas",
	"library/templates/choice.go":        "which template suits a picture, for suggesting",
	"library/writer/details.go":          "a LoRA's details, for suggesting",
	"motion/adapt.go":                    "a clip's prompt for another model, for motion",
	"motion/motion.go":                   "a clip's prompt, for motion",
	"plugins/chat/answering/answer.go":   "a chat's reply, for conversing",
	"plugins/chat/briefing/brief.go":     "a chat's instructions, for conversing",
	"plugins/chat/writer/next.go":        "what a person may say next, for suggesting",
	"plugins/chat/writer/repeats.go":     "a run's prompts told apart, for ideas",
	"plugins/chat/writer/runname.go":     "a run's name, for naming",
	"plugins/chat/writer/scenes.go":      "a run's prompts, for ideas",
	"plugins/chat/writer/summary.go":     "what a chat's older messages said, for conversing",
	"plugins/chat/writer/title.go":       "a chat's title, for naming",
	"plugins/dream/generate/saved.go":    "what a saved picture shows, for seeing",
	"plugins/dream/proposals/drafts.go":  "a project's brief, for suggesting",
	"plugins/dream/quality/quality.go":   "a review of a picture, for seeing",
	"plugins/dream/worker/characters.go": "a character, for ideas",
	"plugins/dream/writer/change.go":     "a prompt with one change, for rewriting",
	"plugins/dream/writer/clip.go":       "a clip's prompt from its picture, for motion",
	"plugins/dream/writer/reply.go":      "how Dream asks for a prompt, for ideas",
	"plugins/dream/writer/saved.go":      "a prompt from saved work, for ideas",
	"plugins/dream/writer/writing.go":    "a Dream image's prompt, for ideas",
	"plugins/taste/writer/ideas.go":      "a menu's ideas, for ideas",
	"plugins/taste/writer/writer.go":     "what someone's work says of their taste, for suggesting",
}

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

// writes reports whether a file words messages for a text model, or asks one, be it through the assistant's
// WriteAs or its Write, which alone of that name takes five values.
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
			found = found || slices.Contains([]string{"AskCloud", "AskVision", "AsPreset", "WriteAs"}, called(call)) || called(call) == "Write" && len(call.Args) == 5
		}
		found = found || is(n, "asking", "Ask", "See", "Write") || is(n, "radiance", "ChatSettings")
		return !found
	})
	return found
}

func TestOnlyTheTreeWritesToTextModels(t *testing.T) {
	t.Parallel()
	still := map[string]bool{}
	for _, dir := range []string{"../../cmd", ".."} {
		files(t, dir, func(path string, f *ast.File) {
			path = strings.TrimPrefix(path, "../")
			if strings.HasPrefix(path, "llm/") || strings.HasPrefix(path, "radiance/") || slices.ContainsFunc(carriers, func(dir string) bool { return strings.HasPrefix(path, dir+"/") }) || !writes(f) {
				return
			}
			still[path] = true
			if outside[path] == "" {
				t.Errorf("%s writes to a text model, which belongs in internal/llm", path)
			}
		})
	}
	for path := range outside {
		if !still[path] {
			t.Errorf("%s no longer writes to a text model: take it off the list", path)
		}
	}
}
