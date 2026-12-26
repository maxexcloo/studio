package updater

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	ModeOff   = "off"
	ModeCheck = "check"
	ModeAuto  = "auto"

	StateIdle        = "idle"
	StateChecking    = "checking"
	StateDownloading = "downloading"
	StateInstalling  = "installing"
	StateRestarting  = "restarting"
	StateError       = "error"

	DefaultReleaseURL   = "https://api.github.com/repos/maxexcloo/studio/releases/latest"
	DefaultInterval     = 6 * time.Hour
	DefaultStartupDelay = 30 * time.Second
	DefaultIdlePoll     = 30 * time.Second

	maxChecksumBytes = 1 << 20
	maxBinaryBytes   = 512 << 20
)

var (
	ErrBusy     = errors.New("an update check or installation is already in progress")
	ErrDevBuild = errors.New("development builds do not self-update automatically")
	ErrUpToDate = errors.New("Studio is already up to date")
)

// Status describes the standalone binary updater's current state.
type Status struct {
	Mode       string `json:"mode"`
	Current    string `json:"current"`
	Latest     string `json:"latest,omitempty"`
	ReleaseURL string `json:"releaseUrl,omitempty"`
	Available  bool   `json:"available"`
	Dev        bool   `json:"dev,omitempty"`
	State      string `json:"state"`
	CheckedAt  string `json:"checkedAt,omitempty"`
	Error      string `json:"error,omitempty"`
}

// Options configures an Updater instance.
type Options struct {
	// Binary is the release binary prefix ("studio" or "studio-agent"); defaults to "studio".
	Binary         string
	ExecutablePath string
	Version        string
	Mode           string
	GOOS           string
	GOARCH         string
	ReleaseURL     string
	HTTPClient     *http.Client
	Interval       time.Duration
	StartupDelay   time.Duration
	IdlePoll       time.Duration
	VerifyExec     *bool
	IsIdle         func() bool
	OnChange       func(Status)
	OnRestart      func()
}

// Updater checks GitHub Releases and updates a standalone Studio binary in place.
type Updater struct {
	exePath      string
	goos         string
	goarch       string
	assetName    string
	releaseURL   string
	client       *http.Client
	interval     time.Duration
	startupDelay time.Duration
	idlePoll     time.Duration
	verifyExec   bool
	isIdle       func() bool
	onChange     func(Status)
	onRestart    func()

	mu          sync.Mutex
	status      Status
	currentTag  string
	etag        string
	assetURL    string
	sumsURL     string
	lastChecked time.Time
	busy        bool
	wake        chan struct{}
}

// InContainer reports whether Studio appears to be running inside a container.
func InContainer() bool {
	if os.Getenv("STUDIO_CONTAINER") != "" || os.Getenv("KUBERNETES_SERVICE_HOST") != "" || os.Getenv("container") != "" {
		return true
	}
	for _, marker := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(marker); err == nil {
			return true
		}
	}
	return false
}

// AssetName returns the GitHub Release asset name for Studio on a Go OS and architecture pair.
func AssetName(goos, goarch string) (string, bool) {
	return AssetNameFor("studio", goos, goarch)
}

// AssetNameFor returns the GitHub Release asset name for binary ("studio" or "studio-agent") on
// a Go OS and architecture pair.
func AssetNameFor(binary, goos, goarch string) (string, bool) {
	if binary == "" {
		binary = "studio"
	}
	switch goos + "/" + goarch {
	case "darwin/amd64":
		return binary + "-Darwin-x86_64", true
	case "darwin/arm64":
		return binary + "-Darwin-arm64", true
	case "linux/amd64":
		return binary + "-Linux-x86_64", true
	case "linux/arm64":
		return binary + "-Linux-aarch64", true
	case "windows/amd64":
		return binary + "-Windows-x86_64.exe", true
	default:
		return "", false
	}
}

// ExecutablePath returns the resolved path to the running Studio binary.
func ExecutablePath() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		return resolved, nil
	}
	return exe, nil
}

// CleanupOld removes a leftover .old executable from a previous Windows update.
func CleanupOld(exePath string) {
	if exePath == "" {
		return
	}
	_ = os.Remove(exePath + ".old")
}

// DirWritable reports whether the current process can create files in dir.
func DirWritable(dir string) bool {
	if dir == "" {
		return false
	}
	f, err := os.CreateTemp(dir, ".studio-update-probe-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

// Detect returns an Updater when Studio runs as a writable standalone binary on a supported
// platform, or nil in containers and read-only locations.
func Detect(opts Options) *Updater {
	if InContainer() {
		return nil
	}
	goos := opts.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := opts.GOARCH
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	if _, ok := AssetNameFor(opts.Binary, goos, goarch); !ok {
		return nil
	}
	if opts.ExecutablePath == "" {
		exe, err := ExecutablePath()
		if err != nil {
			return nil
		}
		opts.ExecutablePath = exe
	}
	if !DirWritable(filepath.Dir(opts.ExecutablePath)) {
		return nil
	}
	return New(opts)
}

// New constructs an Updater directly (used by Detect and tests).
func New(opts Options) *Updater {
	goos := opts.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := opts.GOARCH
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	asset, _ := AssetNameFor(opts.Binary, goos, goarch)
	releaseURL := opts.ReleaseURL
	if releaseURL == "" {
		releaseURL = DefaultReleaseURL
	}
	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Minute}
	}
	interval := opts.Interval
	if interval <= 0 {
		interval = DefaultInterval
	}
	startupDelay := opts.StartupDelay
	if startupDelay == 0 {
		startupDelay = DefaultStartupDelay
	}
	idlePoll := opts.IdlePoll
	if idlePoll <= 0 {
		idlePoll = DefaultIdlePoll
	}
	verifyExec := true
	if opts.VerifyExec != nil {
		verifyExec = *opts.VerifyExec
	}
	mode := opts.Mode
	if mode != ModeOff && mode != ModeCheck && mode != ModeAuto {
		mode = ModeCheck
	}
	tag := CurrentTag(opts.Version)
	current := tag
	if current == "" {
		current = strings.TrimSpace(opts.Version)
		if current == "" {
			current = "dev"
		}
	}
	return &Updater{
		exePath:      opts.ExecutablePath,
		goos:         goos,
		goarch:       goarch,
		assetName:    asset,
		releaseURL:   releaseURL,
		client:       client,
		interval:     interval,
		startupDelay: startupDelay,
		idlePoll:     idlePoll,
		verifyExec:   verifyExec,
		isIdle:       opts.IsIdle,
		onChange:     opts.OnChange,
		onRestart:    opts.OnRestart,
		currentTag:   tag,
		status: Status{
			Mode:    mode,
			Current: current,
			Dev:     tag == "",
			State:   StateIdle,
		},
		wake: make(chan struct{}, 1),
	}
}

// CurrentTag extracts a numeric dotted release tag (e.g. "2026.12.26.7564") from Studio's
// build version string ("2026.12.26.7564 (996bafd)"), or returns "" for dev builds.
func CurrentTag(version string) string {
	v := strings.TrimSpace(version)
	if v == "" || v == "dev" {
		return ""
	}
	if head, _, ok := strings.Cut(v, " "); ok {
		v = head
	}
	v = strings.TrimPrefix(v, "v")
	if _, ok := parseParts(v); !ok {
		return ""
	}
	return v
}

func parseParts(tag string) ([]int, bool) {
	if tag == "" {
		return nil, false
	}
	raw := strings.Split(tag, ".")
	parts := make([]int, len(raw))
	for i, s := range raw {
		if s == "" {
			return nil, false
		}
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 {
			return nil, false
		}
		parts[i] = n
	}
	return parts, true
}

// CompareVersions compares two dotted numeric release tags, returning -1, 0 or 1.
func CompareVersions(a, b string) int {
	pa, okA := parseParts(strings.TrimPrefix(strings.TrimSpace(a), "v"))
	pb, okB := parseParts(strings.TrimPrefix(strings.TrimSpace(b), "v"))
	if !okA || !okB {
		return strings.Compare(a, b)
	}
	n := max(len(pa), len(pb))
	for i := range n {
		var va, vb int
		if i < len(pa) {
			va = pa[i]
		}
		if i < len(pb) {
			vb = pb[i]
		}
		if va < vb {
			return -1
		}
		if va > vb {
			return 1
		}
	}
	return 0
}

// IsNewer reports whether latest is strictly newer than current. Both must be valid release tags;
// dev builds (empty current) never return true.
func IsNewer(current, latest string) bool {
	current = strings.TrimPrefix(strings.TrimSpace(current), "v")
	latest = strings.TrimPrefix(strings.TrimSpace(latest), "v")
	if _, ok := parseParts(current); !ok {
		return false
	}
	if _, ok := parseParts(latest); !ok {
		return false
	}
	return CompareVersions(latest, current) > 0
}

// Status returns a snapshot of the updater's current state.
func (u *Updater) Status() Status {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.status
}

// SetMode updates the updater mode live ("off", "check" or "auto").
func (u *Updater) SetMode(mode string) {
	if mode != ModeOff && mode != ModeCheck && mode != ModeAuto {
		return
	}
	u.mu.Lock()
	changed := u.status.Mode != mode
	u.status.Mode = mode
	snap := u.status
	u.mu.Unlock()
	if changed {
		u.notify(snap)
		select {
		case u.wake <- struct{}{}:
		default:
		}
	}
}

func (u *Updater) notify(s Status) {
	if u.onChange != nil {
		u.onChange(s)
	}
}

type releaseResponse struct {
	TagName    string         `json:"tag_name"`
	HTMLURL    string         `json:"html_url"`
	Draft      bool           `json:"draft"`
	Prerelease bool           `json:"prerelease"`
	Assets     []releaseAsset `json:"assets"`
}

type releaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

// Check queries GitHub Releases for the latest Studio release.
func (u *Updater) Check(ctx context.Context) (Status, error) {
	u.mu.Lock()
	if u.busy || u.status.State == StateRestarting {
		s := u.status
		u.mu.Unlock()
		return s, ErrBusy
	}
	u.busy = true
	etag := u.etag
	u.status.State = StateChecking
	u.status.Error = ""
	snap := u.status
	u.mu.Unlock()
	u.notify(snap)

	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
	}()

	return u.checkLocked(ctx, etag)
}

func (u *Updater) checkLocked(ctx context.Context, etag string) (Status, error) {
	if u.assetName == "" {
		return u.fail(fmt.Errorf("no release binary for %s/%s", u.goos, u.goarch))
	}
	reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u.releaseURL, nil)
	if err != nil {
		return u.fail(err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "studio/"+u.status.Current)
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	res, err := u.client.Do(req)
	if err != nil {
		return u.fail(fmt.Errorf("couldn't check for updates: %w", err))
	}
	defer res.Body.Close()

	checkedAt := time.Now()
	now := checkedAt.UTC().Format(time.RFC3339)
	if res.StatusCode == http.StatusNotModified {
		u.mu.Lock()
		u.lastChecked = checkedAt
		u.status.State = StateIdle
		u.status.CheckedAt = now
		u.status.Error = ""
		snap := u.status
		u.mu.Unlock()
		u.notify(snap)
		return snap, nil
	}
	if res.StatusCode != http.StatusOK {
		return u.fail(fmt.Errorf("couldn't check for updates (HTTP %d)", res.StatusCode))
	}
	var rel releaseResponse
	if err := json.NewDecoder(io.LimitReader(res.Body, maxChecksumBytes)).Decode(&rel); err != nil {
		return u.fail(fmt.Errorf("couldn't read release metadata: %w", err))
	}
	if rel.Draft || rel.Prerelease || rel.TagName == "" {
		return u.fail(errors.New("latest release metadata is incomplete"))
	}
	var assetURL, sumsURL string
	for _, a := range rel.Assets {
		switch a.Name {
		case u.assetName:
			assetURL = a.BrowserDownloadURL
		case "SHA256SUMS":
			sumsURL = a.BrowserDownloadURL
		}
	}
	if assetURL == "" || sumsURL == "" {
		return u.fail(fmt.Errorf("release %s does not include %s and SHA256SUMS", rel.TagName, u.assetName))
	}
	latest := strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v")
	u.mu.Lock()
	u.etag = res.Header.Get("ETag")
	u.assetURL = assetURL
	u.sumsURL = sumsURL
	u.lastChecked = checkedAt
	u.status.Latest = latest
	u.status.ReleaseURL = rel.HTMLURL
	u.status.Available = IsNewer(u.currentTag, latest)
	u.status.State = StateIdle
	u.status.CheckedAt = now
	u.status.Error = ""
	snap := u.status
	u.mu.Unlock()
	u.notify(snap)
	if snap.Available && snap.Mode == ModeAuto {
		select {
		case u.wake <- struct{}{}:
		default:
		}
	}
	return snap, nil
}

func (u *Updater) fail(err error) (Status, error) {
	u.mu.Lock()
	u.status.State = StateError
	u.status.Error = err.Error()
	snap := u.status
	u.mu.Unlock()
	u.notify(snap)
	return snap, err
}

// StartApply validates that an update can begin and runs Apply in the background, calling
// OnRestart once the new binary is verified and in place.
func (u *Updater) StartApply(ctx context.Context) (Status, error) {
	u.mu.Lock()
	if u.busy || u.status.State == StateRestarting {
		s := u.status
		u.mu.Unlock()
		return s, ErrBusy
	}
	if u.status.Dev {
		s := u.status
		u.mu.Unlock()
		return s, ErrDevBuild
	}
	if !u.status.Available || u.assetURL == "" || u.sumsURL == "" {
		s := u.status
		u.mu.Unlock()
		return s, ErrUpToDate
	}
	u.busy = true
	u.status.State = StateDownloading
	u.status.Error = ""
	snap := u.status
	assetURL, sumsURL, targetTag := u.assetURL, u.sumsURL, u.status.Latest
	u.mu.Unlock()
	u.notify(snap)

	go func() {
		applyCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		defer func() {
			u.mu.Lock()
			u.busy = false
			u.mu.Unlock()
		}()
		if _, err := u.installLocked(applyCtx, assetURL, sumsURL, targetTag); err != nil {
			slog.Warn("Studio update failed", "error", err)
			return
		}
		if u.onRestart != nil {
			// Give SSE a moment to deliver the restarting status before shutdown.
			select {
			case <-time.After(250 * time.Millisecond):
			case <-applyCtx.Done():
				return
			}
			u.onRestart()
		}
	}()
	return snap, nil
}

// Apply synchronously checks (if needed), downloads, verifies and installs the latest release.
// When force is true, dev builds and already-matching versions may still be replaced (for CLI use).
func (u *Updater) Apply(ctx context.Context, force bool) (Status, error) {
	u.mu.Lock()
	if u.busy || u.status.State == StateRestarting {
		s := u.status
		u.mu.Unlock()
		return s, ErrBusy
	}
	if !force && u.status.Dev {
		s := u.status
		u.mu.Unlock()
		return s, ErrDevBuild
	}
	u.busy = true
	etag := u.etag
	assetURL := u.assetURL
	sumsURL := u.sumsURL
	targetTag := u.status.Latest
	available := u.status.Available
	u.mu.Unlock()

	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
	}()

	if assetURL == "" || sumsURL == "" || (!available && !force) {
		snap, err := u.checkLocked(ctx, etag)
		if err != nil {
			return snap, err
		}
		u.mu.Lock()
		assetURL, sumsURL, targetTag, available = u.assetURL, u.sumsURL, u.status.Latest, u.status.Available
		u.mu.Unlock()
		if !force && !available {
			return snap, ErrUpToDate
		}
	}
	return u.installLocked(ctx, assetURL, sumsURL, targetTag)
}

func (u *Updater) installLocked(ctx context.Context, assetURL, sumsURL, targetTag string) (Status, error) {
	u.mu.Lock()
	u.status.State = StateDownloading
	u.status.Error = ""
	snap := u.status
	u.mu.Unlock()
	u.notify(snap)

	expectedSum, err := u.fetchChecksum(ctx, sumsURL)
	if err != nil {
		return u.fail(err)
	}
	tmpPath, err := u.downloadBinary(ctx, assetURL, expectedSum)
	if err != nil {
		return u.fail(err)
	}
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	u.mu.Lock()
	u.status.State = StateInstalling
	snap = u.status
	u.mu.Unlock()
	u.notify(snap)

	if u.verifyExec {
		if err := verifyBinary(ctx, tmpPath, targetTag); err != nil {
			return u.fail(err)
		}
	}
	if err := replaceBinary(u.exePath, tmpPath, u.goos); err != nil {
		return u.fail(fmt.Errorf("couldn't replace Studio binary: %w", err))
	}
	tmpPath = ""

	u.mu.Lock()
	u.status.State = StateRestarting
	u.status.Available = false
	u.status.Error = ""
	snap = u.status
	u.mu.Unlock()
	u.notify(snap)
	slog.Info("Studio binary updated", "from", snap.Current, "to", targetTag)
	return snap, nil
}

func (u *Updater) fetchChecksum(ctx context.Context, sumsURL string) ([]byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, sumsURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "studio/"+u.status.Current)
	res, err := u.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("couldn't download SHA256SUMS: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("couldn't download SHA256SUMS (HTTP %d)", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxChecksumBytes))
	if err != nil {
		return nil, fmt.Errorf("couldn't read SHA256SUMS: %w", err)
	}
	return parseChecksum(body, u.assetName)
}

func parseChecksum(body []byte, asset string) ([]byte, error) {
	scanner := bufio.NewScanner(bytes.NewReader(body))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		name := strings.TrimPrefix(strings.TrimPrefix(fields[1], "*"), "./")
		if name != asset {
			continue
		}
		sum, err := hex.DecodeString(fields[0])
		if err != nil || len(sum) != sha256.Size {
			return nil, fmt.Errorf("invalid SHA-256 entry for %s", asset)
		}
		return sum, nil
	}
	return nil, fmt.Errorf("SHA256SUMS does not contain %s", asset)
}

func (u *Updater) downloadBinary(ctx context.Context, assetURL string, expectedSum []byte) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, assetURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "studio/"+u.status.Current)
	res, err := u.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("couldn't download update: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("couldn't download update (HTTP %d)", res.StatusCode)
	}
	dir := filepath.Dir(u.exePath)
	pattern := ".studio-update-*"
	if u.goos == "windows" {
		pattern = ".studio-update-*.exe"
	}
	tmp, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return "", fmt.Errorf("couldn't stage update in %s: %w", dir, err)
	}
	tmpPath := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}

	hasher := sha256.New()
	limited := io.LimitReader(res.Body, maxBinaryBytes+1)
	n, err := io.Copy(io.MultiWriter(tmp, hasher), limited)
	if err != nil {
		cleanup()
		return "", fmt.Errorf("couldn't download update: %w", err)
	}
	if n == 0 || n > maxBinaryBytes {
		cleanup()
		return "", errors.New("downloaded update has an unexpected size")
	}
	if !bytes.Equal(hasher.Sum(nil), expectedSum) {
		cleanup()
		return "", errors.New("update checksum verification failed")
	}
	mode := os.FileMode(0o755)
	if info, err := os.Stat(u.exePath); err == nil {
		mode = info.Mode().Perm()
		if u.goos != "windows" {
			mode |= 0o111
		}
	}
	if err := tmp.Chmod(mode); err != nil && u.goos != "windows" {
		cleanup()
		return "", fmt.Errorf("couldn't set permissions on update: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return "", fmt.Errorf("couldn't flush update to disk: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("couldn't close staged update: %w", err)
	}
	return tmpPath, nil
}

func verifyBinary(ctx context.Context, path, expectedTag string) error {
	verifyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(verifyCtx, path, "version").CombinedOutput()
	if err != nil {
		return fmt.Errorf("downloaded binary failed self-check: %w", err)
	}
	if expectedTag != "" && !strings.Contains(string(out), expectedTag) {
		return fmt.Errorf("downloaded binary reported %q instead of %s", strings.TrimSpace(string(out)), expectedTag)
	}
	return nil
}

func replaceBinary(exePath, tmpPath, goos string) error {
	if goos == "windows" {
		oldPath := exePath + ".old"
		_ = os.Remove(oldPath)
		if err := os.Rename(exePath, oldPath); err != nil {
			return err
		}
		if err := os.Rename(tmpPath, exePath); err != nil {
			_ = os.Rename(oldPath, exePath)
			return err
		}
		return nil
	}
	return os.Rename(tmpPath, exePath)
}

// Run periodically checks for updates (when mode is "check" or "auto") and installs them once
// Studio is idle (when mode is "auto").
func (u *Updater) Run(ctx context.Context) {
	if u.startupDelay > 0 {
		timer := time.NewTimer(u.startupDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		case <-u.wake:
			timer.Stop()
		}
	}
	// On Windows, startup CleanupOld can race with the previous process exiting.
	CleanupOld(u.exePath)
	for {
		if ctx.Err() != nil {
			return
		}
		u.mu.Lock()
		status, lastChecked := u.status, u.lastChecked
		u.mu.Unlock()
		if status.State == StateRestarting {
			return
		}
		if status.Mode == ModeOff {
			select {
			case <-ctx.Done():
				return
			case <-u.wake:
				continue
			}
		}
		if lastChecked.IsZero() || time.Since(lastChecked) >= u.interval {
			if snap, err := u.Check(ctx); err != nil {
				if !errors.Is(err, ErrBusy) && ctx.Err() == nil {
					slog.Warn("Studio update check failed", "error", err)
				}
				u.mu.Lock()
				u.lastChecked = time.Now()
				lastChecked = u.lastChecked
				u.mu.Unlock()
			} else {
				status = snap
				u.mu.Lock()
				lastChecked = u.lastChecked
				u.mu.Unlock()
			}
		}
		if status.Mode == ModeAuto && status.Available && !status.Dev {
			if u.isIdle == nil || u.isIdle() {
				if _, err := u.Apply(ctx, false); err != nil {
					if !errors.Is(err, ErrBusy) && !errors.Is(err, ErrUpToDate) && ctx.Err() == nil {
						slog.Warn("Studio automatic update failed", "error", err)
					}
				} else {
					if u.onRestart != nil {
						select {
						case <-time.After(250 * time.Millisecond):
						case <-ctx.Done():
							return
						}
						u.onRestart()
					}
					return
				}
			} else {
				// Wait for running jobs to finish before installing.
				timer := time.NewTimer(u.idlePoll)
				select {
				case <-ctx.Done():
					timer.Stop()
					return
				case <-timer.C:
				case <-u.wake:
					timer.Stop()
				}
				continue
			}
		}
		wait := u.interval - time.Since(lastChecked)
		if wait < time.Second {
			wait = time.Second
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		case <-u.wake:
			timer.Stop()
		}
	}
}
