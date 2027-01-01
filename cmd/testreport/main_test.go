package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// fixture is a module with a package that passes, one that fails, one that panics and one that doesn't build.
var fixture = map[string]string{
	"go.mod":           "module fixture\n\ngo 1.27\n",
	"none/none.go":     "package none\n",
	"passes/a_test.go": "package passes\n\nimport \"testing\"\n\nfunc TestQuiet(t *testing.T) { t.Log(\"unsaid\") }\n",
	"broken/a_test.go": "package broken\n\nimport \"testing\"\n\nfunc TestNothing(t *testing.T) { missing() }\n",
	"panics/a_test.go": "package panics\n\nimport \"testing\"\n\nfunc TestStops(t *testing.T) { panic(\"out of gum trees\") }\n",
	"fails/a_test.go":  "package fails\n\nimport (\n\t\"fmt\"\n\t\"testing\"\n)\n\nfunc TestPasses(t *testing.T) {\n\tt.Log(\"kept to itself\\nand this\")\n\tfmt.Println(\"WARNING: DATA RACE\")\n}\n\nfunc TestFails(t *testing.T) {\n\tt.Run(\"wattle\", func(t *testing.T) { t.Error(\"no wattle\") })\n\tt.Run(\"gum\", func(t *testing.T) { t.Log(\"gum is fine\") })\n}\n",
	"passes/passes.go": "package passes\n",
	"fails/fails.go":   "package fails\n",
	"panics/panics.go": "package panics\n",
	"broken/broken.go": "package broken\n",
}

func run(t *testing.T, dir string, packages ...string) (string, bool) {
	t.Helper()
	cmd := exec.Command("go", append([]string{"test", "-vet=off", "-json"}, packages...)...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GOFLAGS=", "GOWORK=off")
	said, _ := cmd.Output()
	var out strings.Builder
	failed, err := report(strings.NewReader(string(said)), &out)
	if err != nil {
		t.Fatal(err)
	}
	return out.String(), failed
}

func TestAReportReadsAsGoTestDoes(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for name, content := range fixture {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	quiet, failed := run(t, dir, "./none", "./passes")
	if want := `^\?   \tfixture/none\t\[no test files\]\nok  \tfixture/passes\t\S+\n::group::Slowest Tests\n +\d+\.\ds  fixture/passes  TestQuiet\n::endgroup::\n$`; failed || !regexp.MustCompile(want).MatchString(quiet) {
		t.Errorf("packages that pass, failed %v, read:\n%s", failed, quiet)
	}
	if again, _ := run(t, dir, "./passes"); !strings.Contains(again, "(cached)") || strings.Contains(again, "TestQuiet") {
		t.Errorf("a cached package's old times are listed:\n%s", again)
	}
	loud, failed := run(t, dir, "./fails")
	if want := `^WARNING: DATA RACE\n--- FAIL: TestFails \(\S+\)\n--- FAIL: TestFails/wattle \(\S+\)\n    a_test.go:14: no wattle\nFAIL\nFAIL\tfixture/fails\t`; !failed || !regexp.MustCompile(want).MatchString(loud) {
		t.Errorf("a package that fails, failed %v, reads:\n%s", failed, loud)
	}
	if stopped, failed := run(t, dir, "./panics"); !failed || !strings.Contains(stopped, "panic: out of gum trees") || !strings.Contains(stopped, "a_test.go:5") {
		t.Errorf("a package that panics, failed %v, reads:\n%s", failed, stopped)
	}
	if broken, failed := run(t, dir, "./broken"); !failed || !strings.Contains(broken, "undefined: missing") || !strings.Contains(broken, "[build failed]") {
		t.Errorf("a package that doesn't build, failed %v, reads:\n%s", failed, broken)
	}
}
