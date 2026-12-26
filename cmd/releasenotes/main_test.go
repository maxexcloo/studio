package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGroupCommitsAndSanitisation(t *testing.T) {
	commits := []commitEntry{
		{sha: "1", subject: "Add collapsible groups and tables (#4858)"},
		{sha: "2", subject: "Fix Backend Bugs & Plugin Isolation (#4852)"},
		{sha: "3", subject: "Centre the collapsed composer's prompt vertically (#4851)"},
		{sha: "4", subject: "Update README and docs/setup.md for new defaults (#4801)"},
		{sha: "5", subject: "Update dependency vite to v8.4.6 (#4833)"},
		{sha: "6", subject: "Merge pull request #9999 from maxexcloo/branch"},
		{sha: "7", subject: "Merge branch 'main' into feature"},
		// Duplicate cleaned subject should be deduplicated.
		{sha: "8", subject: "add collapsible groups and tables (#4858)"},
		// Private ops references must be stripped.
		{sha: "9", subject: "Guard token refresh (maxexcloo/ops#42 ops#7 https://github.com/maxexcloo/ops/issues/9) (#4860)"},
		// Conventional commit prefix should classify and strip cleanly.
		{sha: "10", subject: "feat(chat): stream progress updates (#4861)"},
	}

	groups, total := groupCommits(commits)
	if total != 7 {
		t.Fatalf("got %d grouped commits, want 7", total)
	}
	if len(groups[catFeatures]) != 2 {
		t.Fatalf("features = %+v, want 2", groups[catFeatures])
	}
	if groups[catFeatures][1].text != "Stream progress updates" || groups[catFeatures][1].pr != "4861" {
		t.Fatalf("conventional feat = %+v, want Stream progress updates #4861", groups[catFeatures][1])
	}
	if len(groups[catFixes]) != 2 {
		t.Fatalf("fixes = %+v, want 2", groups[catFixes])
	}
	if strings.Contains(strings.ToLower(groups[catFixes][1].text), "ops") {
		t.Fatalf("private ops reference leaked: %q", groups[catFixes][1].text)
	}
	if groups[catFixes][1].text != "Guard token refresh" || groups[catFixes][1].pr != "4860" {
		t.Fatalf("sanitised fix = %+v, want Guard token refresh #4860", groups[catFixes][1])
	}
	if len(groups[catUI]) != 1 {
		t.Fatalf("ui = %+v, want 1", groups[catUI])
	}
	if len(groups[catDocs]) != 1 {
		t.Fatalf("docs = %+v, want 1", groups[catDocs])
	}
	if len(groups[catOther]) != 1 {
		t.Fatalf("other = %+v, want 1", groups[catOther])
	}
}

func TestRenderNotesVariants(t *testing.T) {
	allAssets := []string{
		"LICENSE",
		"NOTICE",
		"SHA256SUMS",
		"studio-Darwin-arm64",
		"studio-Darwin-x86_64",
		"studio-Linux-aarch64",
		"studio-Linux-x86_64",
		"studio-Windows-x86_64.exe",
	}

	t.Run("full release with updated agent and binaries", func(t *testing.T) {
		bothAssets := append(append([]string{}, allAssets...),
			"studio-agent-Darwin-arm64",
			"studio-agent-Darwin-x86_64",
			"studio-agent-Linux-aarch64",
			"studio-agent-Linux-x86_64",
			"studio-agent-Windows-x86_64.exe",
		)
		got := renderNotes(options{
			version:    "2026.12.25.7484",
			prev:       "2026.12.25.7457",
			repo:       "maxexcloo/studio",
			image:      "ghcr.io/maxexcloo/studio",
			agentImage: "ghcr.io/maxexcloo/studio-agent",
			agentState: "updated",
			assets:     bothAssets,
		}, []commitEntry{
			{sha: "1", subject: "Add voice picker (#101)"},
			{sha: "2", subject: "Fix retry loop (#102)"},
		}, false)

		for _, want := range []string{
			"2 changes since `2026.12.25.7457` — 1 new feature and 1 fix.",
			"## What's Changed",
			"### New Features",
			"- Add voice picker ([#101](https://github.com/maxexcloo/studio/pull/101))",
			"### Fixes & Reliability",
			"- Fix retry loop ([#102](https://github.com/maxexcloo/studio/pull/102))",
			"docker pull ghcr.io/maxexcloo/studio:2026.12.25.7484",
			"docker pull ghcr.io/maxexcloo/studio-agent:2026.12.25.7484",
			"`studio-agent` was updated in this release.",
			"Static binaries for `studio` and `studio-agent` are attached for Linux (`x86_64`, `arm64`), macOS (`x86_64`, `arm64`) and Windows (`x86_64`).",
			"sha256sum --ignore-missing -c SHA256SUMS",
			"**Full Changelog:** https://github.com/maxexcloo/studio/compare/2026.12.25.7457...2026.12.25.7484",
		} {
			if !strings.Contains(got, want) {
				t.Errorf("missing %q in:\n%s", want, got)
			}
		}
		if strings.Contains(got, "### UI & Experience") {
			t.Errorf("empty section should be omitted:\n%s", got)
		}
	})

	t.Run("unchanged agent and no binaries", func(t *testing.T) {
		got := renderNotes(options{
			version:    "2026.12.25.7457",
			prev:       "2026.12.25.7455",
			repo:       "maxexcloo/studio",
			image:      "ghcr.io/maxexcloo/studio",
			agentImage: "ghcr.io/maxexcloo/studio-agent",
			agentState: "unchanged",
		}, nil, true)

		if !strings.Contains(got, "Re-published from the same commit as `2026.12.25.7455` with no code changes.") {
			t.Fatalf("unexpected same-commit notes:\n%s", got)
		}
		if strings.Contains(got, "studio-agent:2026.12.25.7457") {
			t.Errorf("unchanged agent must not print pull command:\n%s", got)
		}
		if !strings.Contains(got, "`studio-agent` did not change in this release.") {
			t.Errorf("missing unchanged agent note:\n%s", got)
		}
		if strings.Contains(got, "## Binaries & Verification") {
			t.Errorf("binaries section must be omitted when no assets exist:\n%s", got)
		}
	})

	t.Run("initial release without windows or agent", func(t *testing.T) {
		got := renderNotes(options{
			version:    "2026.12.8.1297",
			initial:    true,
			repo:       "maxexcloo/studio",
			image:      "ghcr.io/maxexcloo/studio",
			agentImage: "ghcr.io/maxexcloo/studio-agent",
			agentState: "none",
			assets: []string{
				"SHA256SUMS",
				"studio-Darwin-arm64",
				"studio-Darwin-x86_64",
				"studio-Linux-aarch64",
				"studio-Linux-x86_64",
			},
		}, nil, false)

		if !strings.Contains(got, "Initial packaged release of Studio, publishing container images alongside static binaries for Linux (`x86_64`, `arm64`) and macOS (`x86_64`, `arm64`).") {
			t.Fatalf("unexpected initial notes:\n%s", got)
		}
		if strings.Contains(got, "studio-agent") {
			t.Errorf("agent state none should omit studio-agent:\n%s", got)
		}
		if strings.Contains(got, "Full Changelog") {
			t.Errorf("initial release should omit compare link:\n%s", got)
		}
	})
}

func TestRunInGitRepository(t *testing.T) {
	dir := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=Test",
			"GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=Test",
			"GIT_COMMITTER_EMAIL=test@example.com",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}

	git("init", "-b", "main")
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	write("a.txt", "1\n")
	git("add", "a.txt")
	git("commit", "-m", "Initial commit")
	git("tag", "2026.12.1.10")

	write("b.txt", "2\n")
	git("add", "b.txt")
	git("commit", "-m", "Add dark mode switcher (#12)")

	write("c.txt", "3\n")
	git("add", "c.txt")
	git("commit", "-m", "Fix startup crash on empty config (#13)")

	assetsDir := filepath.Join(dir, "release-assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"studio-Linux-x86_64", "studio-Darwin-arm64", "SHA256SUMS"} {
		write(filepath.Join("release-assets", f), "x")
	}

	outFile := filepath.Join(dir, "notes.md")
	origDir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origDir) })
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}

	if err := run([]string{
		"-version", "2026.12.2.20",
		"-sha", "HEAD",
		"-agent-state", "unchanged",
		"-assets-dir", assetsDir,
		"-out", outFile,
	}); err != nil {
		t.Fatalf("run failed: %v", err)
	}

	raw, err := os.ReadFile(outFile)
	if err != nil {
		t.Fatal(err)
	}
	got := string(raw)
	for _, want := range []string{
		"2 changes since `2026.12.1.10`",
		"- Add dark mode switcher ([#12](https://github.com/maxexcloo/studio/pull/12))",
		"- Fix startup crash on empty config ([#13](https://github.com/maxexcloo/studio/pull/13))",
		"Static binaries are attached for Linux (`x86_64`) and macOS (`arm64`).",
		"https://github.com/maxexcloo/studio/compare/2026.12.1.10...2026.12.2.20",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}
