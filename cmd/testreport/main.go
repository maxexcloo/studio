// Command testreport reads `go test -json` and prints what `go test` would without it: a line for each package, and
// for one that fails its failing tests' output and anything printed straight to the terminal, such as a data race.
// It ends with the slowest tests, and fails if a package did.
package main

import (
	"bufio"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
)

// slowest is how many tests the list ends at.
const slowest = 25

// event is a line of `go test -json`: `go doc test2json` and `go help buildjson`.
type event struct {
	Action, Package, Test, Output, OutputType string
	Elapsed                                   float64
}

// test is one test's or subtest's output so far; a package's own has no name.
type test struct {
	name, result, verdict string
	output                strings.Builder
	elapsed               float64
}

type pkg struct {
	tests  []*test
	byName map[string]*test
	cached bool
}

func (p *pkg) test(name string) *test {
	t, ok := p.byName[name]
	if !ok {
		t = &test{name: name}
		p.byName[name], p.tests = t, append(p.tests, t)
	}
	return t
}

func main() {
	failed, err := report(os.Stdin, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "testreport:", err)
	}
	if failed || err != nil {
		os.Exit(1)
	}
}

func report(in io.Reader, out io.Writer) (failed bool, err error) {
	packages := map[string]*pkg{}
	type timed struct {
		pkg string
		*test
	}
	var times []timed
	lines := bufio.NewReader(in)
	for {
		line, err := lines.ReadString('\n')
		if line != "" {
			var e event
			if json.Unmarshal([]byte(line), &e) != nil || e.Action == "" {
				// Go says some things, such as a fault in its flags, outside its events.
				fmt.Fprint(out, line)
				continue
			}
			p, ok := packages[e.Package]
			if !ok {
				p = &pkg{byName: map[string]*test{}}
				packages[e.Package] = p
			}
			t := p.test(e.Test)
			switch e.Action {
			case "build-output":
				fmt.Fprint(out, e.Output)
			case "output":
				switch {
				case e.Test == "" && strings.HasPrefix(e.Output, "ok ") && strings.Contains(e.Output, "\t(cached)"):
					p.cached = true
				case e.OutputType == "frame" && strings.HasPrefix(strings.TrimSpace(e.Output), "--- "):
					t.verdict = e.Output
					continue
				case e.OutputType == "frame" && e.Test != "":
					continue
				}
				t.output.WriteString(e.Output)
			case "pass", "fail", "skip":
				t.result, t.elapsed = e.Action, e.Elapsed
				if e.Test != "" {
					if !strings.Contains(e.Test, "/") {
						times = append(times, timed{e.Package, t})
					}
					continue
				}
				if p.cached {
					// Their times are an earlier run's.
					times = slices.DeleteFunc(times, func(t timed) bool { return t.pkg == e.Package })
				}
				failed = failed || e.Action == "fail"
				write(out, p, e.Action == "fail")
				delete(packages, e.Package)
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return failed, err
		}
	}
	slices.SortStableFunc(times, func(a, b timed) int { return cmp.Compare(b.elapsed, a.elapsed) })
	// A group GitHub folds, so a failure above stays in view.
	fmt.Fprintln(out, "::group::Slowest Tests")
	for _, t := range times[:min(len(times), slowest)] {
		fmt.Fprintf(out, "%7.1fs  %s  %s\n", t.elapsed, t.pkg, t.name)
	}
	fmt.Fprintln(out, "::endgroup::")
	return failed, nil
}

// write prints a finished package: its last line, and all a failed one's failing tests said before it.
func write(out io.Writer, p *pkg, failed bool) {
	own := p.test("")
	if !failed {
		for line := range strings.Lines(own.output.String()) {
			if strings.HasPrefix(line, "ok ") || strings.HasPrefix(line, "? ") || strings.Contains(line, "[no test files]") {
				fmt.Fprint(out, line)
			}
		}
		return
	}
	for _, t := range p.tests {
		// A race is printed under whichever test ran at the time, which may pass, and a panic leaves tests unfinished.
		if t != own && t.result != "fail" {
			fmt.Fprint(out, unlogged(t.output.String()))
		}
	}
	for _, t := range p.tests {
		if t != own && t.result == "fail" {
			fmt.Fprint(out, t.verdict, t.output.String())
		}
	}
	fmt.Fprint(out, own.output.String())
}

// logged is a line of t.Log's, which a passing test keeps to itself.
var logged = regexp.MustCompile(`^ {4,}\S+\.go:\d+: `)

func unlogged(output string) string {
	var kept strings.Builder
	in := false
	for line := range strings.Lines(output) {
		if in = logged.MatchString(line) || in && strings.HasPrefix(line, "        "); !in {
			kept.WriteString(line)
		}
	}
	return kept.String()
}
