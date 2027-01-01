package internal_test

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var (
	// placed is a path the guide names, with the names it says are there, if any: `a/b.go` (`C`, `D`).
	placed = regexp.MustCompile("`([\\w.-]+(?:/[\\w.-]+)+)`(?: \\(((?:`\\w+`(?:, )?)+)\\))?")
	named  = regexp.MustCompile("`(\\w+)`")
	linked = regexp.MustCompile(`\]\(([^)#]*)(?:#([^)]*))?\)`)
	headed = regexp.MustCompile(`(?m)^#+ (.+)$`)
)

// docs/architecture.md says where each of Studio's parts is, so what it names is there, and what is there is named.
func TestTheGuideToTheCodeMatchesIt(t *testing.T) {
	t.Parallel()
	read := func(path string) string {
		data, err := os.ReadFile(filepath.Join("..", path))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	guide := read("docs/architecture.md")
	if !strings.Contains(read("AGENTS.md"), "docs/architecture.md") {
		t.Error("AGENTS.md doesn't name docs/architecture.md")
	}

	paths := placed.FindAllStringSubmatch(guide, -1)
	if len(paths) == 0 {
		t.Fatal("found no paths in the guide")
	}
	for _, m := range paths {
		// The web app's part leaves out frontend/src.
		path := filepath.Join("..", m[1])
		if _, err := os.Stat(path); err != nil {
			path = filepath.Join("../frontend/src", m[1])
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Errorf("the guide names %s, which isn't there", m[1])
			continue
		}
		if info.IsDir() {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range named.FindAllStringSubmatch(m[2], -1) {
			if !regexp.MustCompile(`\b` + name[1] + `\b`).Match(data) {
				t.Errorf("the guide says %s has %s, which it doesn't", m[1], name[1])
			}
		}
	}

	anchors := map[string]bool{"": true}
	for _, m := range headed.FindAllStringSubmatch(guide, -1) {
		anchors[strings.ReplaceAll(strings.ToLower(m[1]), " ", "-")] = true
	}
	for _, m := range linked.FindAllStringSubmatch(guide, -1) {
		if _, err := os.Stat(filepath.Join("../docs", m[1])); err != nil {
			t.Errorf("the guide links to %s, which isn't there", m[1])
		}
		if m[1] == "" && !anchors[m[2]] {
			t.Errorf("the guide links to #%s, which is no heading of its own", m[2])
		}
	}

	for _, root := range []string{"cmd", "internal", "internal/llm", "frontend/src"} {
		for _, dir := range folders(t, root) {
			if !strings.Contains(guide, "`"+root+"/"+dir+"`") {
				t.Errorf("the guide doesn't say what %s/%s is for", root, dir)
			}
		}
	}
	for _, dir := range folders(t, "internal/plugins") {
		if !strings.Contains(guide, "`"+dir+"`") {
			t.Errorf("the guide doesn't name the %s plugin", dir)
		}
	}
}

// folders are those directly in one of Studio's, by its path in the repository.
func folders(t *testing.T, path string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join("..", path))
	if err != nil {
		t.Fatal(err)
	}
	var found []string
	for _, entry := range entries {
		if entry.IsDir() {
			found = append(found, entry.Name())
		}
	}
	if len(found) == 0 {
		t.Fatalf("found no folders in %s", path)
	}
	return found
}
