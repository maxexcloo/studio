// Command releasenotes writes a release's notes from the commits since the one before, grouped by what they change.
package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type category int

const (
	catFeatures category = iota
	catFixes
	catUI
	catDocs
	catOther
)

type categoryMeta struct {
	id       category
	heading  string
	singular string
	plural   string
}

var categories = []categoryMeta{
	{catFeatures, "New Features", "new feature", "new features"},
	{catFixes, "Fixes & Reliability", "fix", "fixes"},
	{catUI, "UI & Experience", "UI improvement", "UI improvements"},
	{catDocs, "Documentation & Configuration", "docs & config update", "docs & config updates"},
	{catOther, "Other Changes", "other change", "other changes"},
}

type options struct {
	version    string
	sha        string
	prev       string
	initial    bool
	repo       string
	image      string
	agentImage string
	agentState string
	assets     []string
	outPath    string
}

type commitEntry struct {
	sha     string
	subject string
}

type changeItem struct {
	cat  category
	text string
	pr   string
}

var (
	reVersionTag  = regexp.MustCompile(`^\d+\.\d+\.\d+\.\d+$`)
	reTrailingPR  = regexp.MustCompile(`\s*\(#(\d+)\)\s*$`)
	reConvPrefix  = regexp.MustCompile(`^(?i)(feat|fix|docs?|chore|ci|build|refactor|perf|style|test|ui|ux)(\([^)]*\))?!?:\s*`)
	reMergeNoise  = regexp.MustCompile(`^(?i)(merge pull request #\d+|merge (remote-tracking )?branch\b|merge tag\b)`)
	rePrivateOps  = regexp.MustCompile(`(?i)\s*\(?(?:https?://github\.com/maxexcloo/ops\S*|maxexcloo/ops#\d+|\bops#\d+)\)?`)
	reMultiSpace  = regexp.MustCompile(`\s{2,}`)
	reEmptyParens = regexp.MustCompile(`\s*\(\s*\)`)
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "releasenotes: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("releasenotes", flag.ContinueOnError)
	var opts options
	var assetsCSV string
	var assetsDir string

	fs.StringVar(&opts.version, "version", "", "release version tag (required)")
	fs.StringVar(&opts.sha, "sha", "", "target commit SHA or ref (defaults to -version if it exists, else HEAD)")
	fs.StringVar(&opts.prev, "prev", "", "previous release tag (auto-discovered from git tags when omitted)")
	fs.BoolVar(&opts.initial, "initial", false, "mark as initial release with no previous tag")
	fs.StringVar(&opts.repo, "repo", "maxexcloo/studio", "GitHub repository in owner/name format")
	fs.StringVar(&opts.image, "image", "ghcr.io/maxexcloo/studio", "Studio container image name without tag")
	fs.StringVar(&opts.agentImage, "agent-image", "ghcr.io/maxexcloo/studio-agent", "Studio Agent container image name without tag")
	fs.StringVar(&opts.agentState, "agent-state", "unchanged", "studio-agent status for this release: updated, unchanged, or none")
	fs.StringVar(&assetsCSV, "assets", "", "comma-separated release asset filenames")
	fs.StringVar(&assetsDir, "assets-dir", "", "directory containing release asset files")
	fs.StringVar(&opts.outPath, "out", "", "output file path (defaults to stdout)")

	if err := fs.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(opts.version) == "" {
		return errors.New("-version is required")
	}
	switch opts.agentState {
	case "updated", "unchanged", "none":
	default:
		return fmt.Errorf("invalid -agent-state %q (want updated, unchanged, or none)", opts.agentState)
	}

	assets, err := collectAssets(assetsCSV, assetsDir)
	if err != nil {
		return err
	}
	opts.assets = assets

	targetRef := opts.sha
	if targetRef == "" {
		if refExists(opts.version) {
			targetRef = opts.version
		} else {
			targetRef = "HEAD"
		}
	}
	targetSHA, err := resolveCommit(targetRef)
	if err != nil {
		return fmt.Errorf("resolve target %q: %w", targetRef, err)
	}
	opts.sha = targetSHA

	if !opts.initial && opts.prev == "" {
		prev, err := findPreviousTag(opts.version, targetSHA)
		if err != nil {
			return fmt.Errorf("find previous tag: %w", err)
		}
		opts.prev = prev
	}

	var commits []commitEntry
	sameCommit := false
	if !opts.initial && opts.prev != "" {
		prevSHA, err := resolveCommit(opts.prev)
		if err != nil {
			return fmt.Errorf("resolve previous tag %q: %w", opts.prev, err)
		}
		if prevSHA == targetSHA {
			sameCommit = true
		} else {
			commits, err = gitCommitsBetween(prevSHA, targetSHA)
			if err != nil {
				return fmt.Errorf("read git log %s..%s: %w", opts.prev, opts.version, err)
			}
		}
	}

	notes := renderNotes(opts, commits, sameCommit)
	if opts.outPath != "" {
		if err := os.WriteFile(opts.outPath, []byte(notes), 0o644); err != nil {
			return fmt.Errorf("write %s: %w", opts.outPath, err)
		}
		return nil
	}
	_, err = os.Stdout.WriteString(notes)
	return err
}

func collectAssets(csv string, dir string) ([]string, error) {
	seen := make(map[string]struct{})
	var out []string
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		base := filepath.Base(name)
		if _, ok := seen[base]; ok {
			return
		}
		seen[base] = struct{}{}
		out = append(out, base)
	}

	if csv != "" {
		for part := range strings.SplitSeq(csv, ",") {
			add(part)
		}
	}
	if dir != "" {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return nil, fmt.Errorf("read assets dir %s: %w", dir, err)
		}
		for _, e := range entries {
			if !e.IsDir() {
				add(e.Name())
			}
		}
	}
	slices.Sort(out)
	return out, nil
}

func refExists(ref string) bool {
	cmd := exec.Command("git", "rev-parse", "--verify", "--quiet", ref+"^{commit}")
	return cmd.Run() == nil
}

func resolveCommit(ref string) (string, error) {
	out, err := gitOutput("rev-parse", "--verify", ref+"^{commit}")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(out), nil
}

func findPreviousTag(version string, targetSHA string) (string, error) {
	out, err := gitOutput("tag", "--merged", targetSHA)
	if err != nil {
		return "", err
	}
	curKey, curIsVer := parseVersion(version)
	var candidates []string
	for line := range strings.SplitSeq(out, "\n") {
		tag := strings.TrimSpace(line)
		if tag == "" || tag == version {
			continue
		}
		key, ok := parseVersion(tag)
		if !ok {
			continue
		}
		if curIsVer && compareVersion(key, curKey) >= 0 {
			continue
		}
		candidates = append(candidates, tag)
	}
	if len(candidates) == 0 {
		return "", nil
	}
	slices.SortFunc(candidates, func(a, b string) int {
		ka, _ := parseVersion(a)
		kb, _ := parseVersion(b)
		return compareVersion(ka, kb)
	})
	return candidates[len(candidates)-1], nil
}

func parseVersion(tag string) ([4]int, bool) {
	var zero [4]int
	if !reVersionTag.MatchString(tag) {
		return zero, false
	}
	parts := strings.Split(tag, ".")
	var out [4]int
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil {
			return zero, false
		}
		out[i] = n
	}
	return out, true
}

func compareVersion(a, b [4]int) int {
	for i := range a {
		if a[i] < b[i] {
			return -1
		}
		if a[i] > b[i] {
			return 1
		}
	}
	return 0
}

func gitCommitsBetween(prevSHA, targetSHA string) ([]commitEntry, error) {
	out, err := gitOutput("log", "--no-merges", "--format=%H%x1f%s", prevSHA+".."+targetSHA)
	if err != nil {
		return nil, err
	}
	var commits []commitEntry
	for line := range strings.SplitSeq(out, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		sha, subj, ok := strings.Cut(line, "\x1f")
		if !ok {
			continue
		}
		commits = append(commits, commitEntry{
			sha:     strings.TrimSpace(sha),
			subject: strings.TrimSpace(subj),
		})
	}
	return commits, nil
}

func gitOutput(args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return "", fmt.Errorf("git %s: %s", strings.Join(args, " "), msg)
		}
		return "", fmt.Errorf("git %s: %w", strings.Join(args, " "), err)
	}
	return stdout.String(), nil
}

func renderNotes(opts options, commits []commitEntry, sameCommit bool) string {
	var b strings.Builder

	groups, total := groupCommits(commits)

	// Overview lead
	switch {
	case opts.initial || opts.prev == "":
		if summary := describeInitialBinaries(opts.assets); summary != "" {
			fmt.Fprintf(&b, "Initial packaged release of Studio, publishing container images alongside %s.\n", summary)
		} else {
			b.WriteString("Initial packaged release of Studio.\n")
		}
	case sameCommit || total == 0:
		fmt.Fprintf(&b, "Re-published from the same commit as `%s` with no code changes.\n", opts.prev)
	default:
		b.WriteString(renderSummary(opts.prev, total, groups))
		b.WriteByte('\n')
	}

	// Grouped What's Changed
	if total > 0 && !opts.initial && opts.prev != "" {
		b.WriteString("\n## What's Changed\n")
		for _, meta := range categories {
			items := groups[meta.id]
			if len(items) == 0 {
				continue
			}
			fmt.Fprintf(&b, "\n### %s\n\n", meta.heading)
			for _, item := range items {
				if item.pr != "" && opts.repo != "" {
					fmt.Fprintf(&b, "- %s ([#%s](https://github.com/%s/pull/%s))\n", item.text, item.pr, opts.repo, item.pr)
				} else {
					fmt.Fprintf(&b, "- %s\n", item.text)
				}
			}
		}
	}

	// Container Images
	if opts.image != "" {
		b.WriteString("\n## Container Images\n\n```sh\n")
		fmt.Fprintf(&b, "docker pull %s:%s\n", opts.image, opts.version)
		if opts.agentState == "updated" && opts.agentImage != "" {
			fmt.Fprintf(&b, "docker pull %s:%s\n", opts.agentImage, opts.version)
		}
		b.WriteString("```\n")
		switch opts.agentState {
		case "updated":
			if opts.agentImage != "" {
				b.WriteString("\n`studio-agent` was updated in this release.\n")
			}
		case "unchanged":
			if opts.agentImage != "" {
				b.WriteString("\n`studio-agent` did not change in this release.\n")
			}
		}
	}

	// Binaries & Verification
	if summary := describeAttachedBinaries(opts.assets); summary != "" {
		b.WriteString("\n## Binaries & Verification\n\n")
		fmt.Fprintf(&b, "%s\n", summary)
		if slices.Contains(opts.assets, "SHA256SUMS") {
			b.WriteString("\nVerify a downloaded binary against `SHA256SUMS`:\n\n```sh\nsha256sum --ignore-missing -c SHA256SUMS\n```\n")
		}
	}

	// Full Changelog
	if !opts.initial && opts.prev != "" && opts.repo != "" {
		fmt.Fprintf(&b, "\n**Full Changelog:** https://github.com/%s/compare/%s...%s\n", opts.repo, opts.prev, opts.version)
	}

	return b.String()
}

func renderSummary(prev string, total int, groups map[category][]changeItem) string {
	noun := "changes"
	if total == 1 {
		noun = "change"
	}
	var parts []string
	for _, meta := range categories {
		n := len(groups[meta.id])
		if n == 0 {
			continue
		}
		label := meta.plural
		if n == 1 {
			label = meta.singular
		}
		parts = append(parts, fmt.Sprintf("%d %s", n, label))
	}
	if len(parts) <= 1 {
		return fmt.Sprintf("%d %s since `%s`.", total, noun, prev)
	}
	return fmt.Sprintf("%d %s since `%s` — %s.", total, noun, prev, joinEnglish(parts))
}

func joinEnglish(parts []string) string {
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return parts[0]
	case 2:
		return parts[0] + " and " + parts[1]
	default:
		return strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
	}
}

func groupCommits(commits []commitEntry) (map[category][]changeItem, int) {
	groups := make(map[category][]changeItem)
	seen := make(map[string]struct{})
	total := 0

	for _, c := range commits {
		subj := strings.TrimSpace(c.subject)
		if subj == "" || reMergeNoise.MatchString(subj) {
			continue
		}

		pr := ""
		if m := reTrailingPR.FindStringSubmatch(subj); m != nil {
			pr = m[1]
			subj = strings.TrimSpace(subj[:len(subj)-len(m[0])])
		}

		convType := ""
		if m := reConvPrefix.FindStringSubmatch(subj); m != nil {
			convType = strings.ToLower(m[1])
			subj = strings.TrimSpace(subj[len(m[0]):])
		}

		subj = sanitiseSubject(subj)
		if subj == "" {
			continue
		}

		dedupeKey := strings.ToLower(subj)
		if _, exists := seen[dedupeKey]; exists {
			continue
		}
		seen[dedupeKey] = struct{}{}

		cat := classify(subj, convType)
		groups[cat] = append(groups[cat], changeItem{
			cat:  cat,
			text: subj,
			pr:   pr,
		})
		total++
	}

	return groups, total
}

func sanitiseSubject(s string) string {
	s = rePrivateOps.ReplaceAllString(s, "")
	s = reEmptyParens.ReplaceAllString(s, "")
	s = reMultiSpace.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	s = strings.TrimRight(s, ".;:")
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	// Capitalise leading lowercase ASCII letter while keeping intentional casing (e.g. studio-agent, iOS, e2e).
	if s[0] >= 'a' && s[0] <= 'z' && !strings.HasPrefix(s, "studio-agent") && !strings.HasPrefix(s, "macOS") && !strings.HasPrefix(s, "iOS") {
		s = strings.ToUpper(s[:1]) + s[1:]
	}
	return s
}

func classify(subject string, convType string) category {
	switch convType {
	case "feat":
		return catFeatures
	case "fix":
		return catFixes
	case "ui", "ux", "style":
		return catUI
	case "doc", "docs":
		return catDocs
	case "ci", "chore", "build", "test", "refactor":
		return catOther
	}

	lower := strings.ToLower(subject)
	first := firstWord(lower)

	// Dependency and CI/test-only maintenance belongs in Other Changes before broader rules match.
	if strings.HasPrefix(lower, "update dependency ") ||
		strings.HasPrefix(lower, "update module ") ||
		strings.HasPrefix(lower, "update all ") ||
		strings.HasPrefix(lower, "pin ") ||
		strings.HasPrefix(lower, "lock ") ||
		strings.HasPrefix(lower, "bump ") ||
		strings.HasPrefix(lower, "tests:") ||
		strings.HasPrefix(lower, "test:") ||
		strings.HasPrefix(lower, "ci:") ||
		strings.HasPrefix(lower, "chore:") ||
		strings.HasPrefix(lower, "shard ") ||
		strings.HasPrefix(lower, "speed up ") && containsAny(lower, "test", "spec", "ci", "vitest", "browser") ||
		containsAny(lower, "tour clicks", "tour spec", "tour shot", "workflow linting", "pre-commit hook", "ci workflow", "github action", "merge pull requests", "through a train", "browser spec", "e2e", "playwright") && !hasPrefixWord(lower, "fix") {
		return catOther
	}

	// Documentation & Configuration
	if hasPrefixWord(lower, "doc", "docs", "document", "configure", "config") ||
		containsAny(lower, "readme", "agents.md", "design.md", "security.md", "documentation", "docs/", "studio.yaml", "studio.example.yaml", "compose.yaml", "kubernetes.yaml", ".env.example", "default settings", "become studio's defaults", "state studio's goal") {
		if !hasPrefixWord(lower, "fix") {
			return catDocs
		}
	}

	// Fixes & Reliability
	if hasPrefixWord(lower,
		"fix", "guard", "prevent", "handle", "stop", "recover", "resolve",
		"retry", "repair", "restore", "validate", "enforce", "ensure", "avoid",
		"clamp", "reject", "wait", "steady", "check", "verify", "protect",
		"block", "refuse", "fail", "bound", "catch", "dedupe", "deduplicate",
	) || containsAny(lower,
		"from going wrong", "race condition", "deadlock", "crash", "panic",
		"memory leak", "timeout", "deadline", "fallback", "retry ", "retries",
		"broken", "regression", "bug", "bugs", "failure", "failures", "error handling",
		"refused ", "interrupted ", "invalid ", "stale ",
	) {
		return catFixes
	}

	// New Features
	if hasPrefixWord(lower,
		"add", "introduce", "support", "implement", "allow", "enable",
		"publish", "release", "launch", "attach", "export", "import",
		"install", "stream", "schedule", "track", "record", "offer",
		"let", "generate", "browse", "create", "build", "provide",
		"extend", "upscale", "animate", "describe", "share", "save",
	) || containsAny(lower,
		"character wizard:", "new plugin", "plugin for", "mcp tool", "mcp server",
		"public chat link", "share link", "voice picker", "hosted embedding",
	) {
		// Some "Let/Make/Keep/Show/Open" phrasing is purely UI polish; keep true feature verbs in Features
		// unless it's clearly a screen-review / layout / styling tweak.
		if first == "let" && containsAny(lower, "tap", "click", "scroll", "drag", "keyboard", "phone", "overlay", "popup", "toolbar", "menu", "width", "height") {
			return catUI
		}
		return catFeatures
	}

	// UI & Experience
	if hasPrefixWord(lower,
		"polish", "improve", "align", "consolidate", "make", "keep", "move",
		"show", "hide", "scope", "clean", "simplify", "tidy", "tidier",
		"centre", "center", "group", "name", "label", "order", "sort",
		"scroll", "open", "close", "collapse", "expand", "put", "place",
		"give", "merge", "remove", "drop", "strip", "render", "load",
		"page", "paginate", "drag", "tap", "click", "select", "switch",
		"list", "edit", "dismiss", "clear", "undo", "copy", "zoom",
		"play", "pause", "skip", "mute", "rate", "like", "dislike",
		"filter", "search", "find", "brand", "section", "screen", "every",
		"one", "details", "view", "viewer", "gallery", "composer", "dream",
		"chat", "iterate", "compare", "civitai", "reddit", "browse", "library",
		"activity", "performance", "taste", "character", "characters", "settings",
		"videos", "images", "audio", "loras", "item", "runs", "storyboard",
	) || containsAny(lower,
		"screen review", "toolbar", "sidebar", "top bar", "menu", "menus",
		"dialog", "modal", "drawer", "badge", "badges", "button", "buttons",
		"heading", "headings", "caption", "captions", "icon", "icons",
		"layout", "spacing", "colour", "color", "theme", "dark", "light",
		"phone", "mobile", "tablet", "desktop", "keyboard", "touch",
		"picker", "chooser", "filter", "filters", "search", "card", "cards",
		"tile", "tiles", "overlay", "backdrop", "notification", "notice",
		"prompt", "copy", "wording", "chrome", "control", "controls",
	) {
		return catUI
	}

	return catOther
}

func firstWord(lower string) string {
	for i, r := range lower {
		if r == ' ' || r == ':' || r == ',' || r == '\'' || r == '/' {
			return lower[:i]
		}
	}
	return lower
}

func hasPrefixWord(lower string, words ...string) bool {
	w := firstWord(lower)
	return slices.Contains(words, w)
}

func containsAny(s string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(s, n) {
			return true
		}
	}
	return false
}

func describeInitialBinaries(assets []string) string {
	studio := describePlatformsFor("studio", assets)
	agent := describePlatformsFor("studio-agent", assets)
	switch {
	case studio != "" && agent != "" && studio == agent:
		return fmt.Sprintf("static binaries for `studio` and `studio-agent` on %s", studio)
	case studio != "" && agent != "":
		return fmt.Sprintf("static binaries for `studio` (%s) and `studio-agent` (%s)", studio, agent)
	case studio != "":
		return fmt.Sprintf("static binaries for %s", studio)
	case agent != "":
		return fmt.Sprintf("static binaries for `studio-agent` on %s", agent)
	default:
		return ""
	}
}

func describeAttachedBinaries(assets []string) string {
	studio := describePlatformsFor("studio", assets)
	agent := describePlatformsFor("studio-agent", assets)
	switch {
	case studio != "" && agent != "" && studio == agent:
		return fmt.Sprintf("Static binaries for `studio` and `studio-agent` are attached for %s.", studio)
	case studio != "" && agent != "":
		return fmt.Sprintf("Static binaries are attached for `studio` (%s) and `studio-agent` (%s).", studio, agent)
	case studio != "":
		return fmt.Sprintf("Static binaries are attached for %s.", studio)
	case agent != "":
		return fmt.Sprintf("Static binaries for `studio-agent` are attached for %s.", agent)
	default:
		return ""
	}
}

func describePlatformsFor(prefix string, assets []string) string {
	has := make(map[string]bool, len(assets))
	for _, a := range assets {
		has[a] = true
	}
	var linuxArch, macArch, winArch []string
	if has[prefix+"-Linux-x86_64"] {
		linuxArch = append(linuxArch, "`x86_64`")
	}
	if has[prefix+"-Linux-aarch64"] {
		linuxArch = append(linuxArch, "`arm64`")
	}
	if has[prefix+"-Darwin-x86_64"] {
		macArch = append(macArch, "`x86_64`")
	}
	if has[prefix+"-Darwin-arm64"] {
		macArch = append(macArch, "`arm64`")
	}
	if has[prefix+"-Windows-x86_64.exe"] {
		winArch = append(winArch, "`x86_64`")
	}
	var parts []string
	if len(linuxArch) > 0 {
		parts = append(parts, fmt.Sprintf("Linux (%s)", strings.Join(linuxArch, ", ")))
	}
	if len(macArch) > 0 {
		parts = append(parts, fmt.Sprintf("macOS (%s)", strings.Join(macArch, ", ")))
	}
	if len(winArch) > 0 {
		parts = append(parts, fmt.Sprintf("Windows (%s)", strings.Join(winArch, ", ")))
	}
	return joinEnglish(parts)
}
