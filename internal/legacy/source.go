package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
)

type source struct {
	db   *sql.DB
	root *os.Root
	// mediaRoot and importsRoot are the media and imported-images folders, when legacy has them.
	mediaRoot, importsRoot *os.Root
	scratch                string
}

// openSource snapshots the legacy database into a new folder under scratch because the
// legacy app may still be writing it.
func openSource(ctx context.Context, dir, scratch string) (_ *source, err error) {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(absolute)
	if err != nil {
		return nil, err
	}
	s := &source{root: root}
	defer func() {
		if err != nil {
			s.close()
		}
	}()
	info, err := root.Stat(database)
	if err != nil {
		return nil, fmt.Errorf("read legacy studio.sqlite: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("legacy studio.sqlite must be a regular file")
	}
	for attempt := 1; ; attempt++ {
		if s.scratch, err = os.MkdirTemp(scratch, "studio-legacy-"); err != nil {
			return nil, err
		}
		var consistent bool
		if consistent, err = s.snapshot(); err != nil {
			return nil, fmt.Errorf("prepare legacy SQLite snapshot: %w", err)
		}
		if consistent {
			break
		}
		os.RemoveAll(s.scratch)
		s.scratch = ""
		if attempt == snapshotAttempts {
			return nil, errors.New("legacy studio.sqlite kept changing while Studio copied it")
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Duration(attempt) * time.Second):
		}
	}
	u := url.URL{Scheme: "file", Path: filepath.Join(s.scratch, database), RawQuery: "mode=ro"}
	s.db, err = sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	s.db.SetMaxOpenConns(1)
	var check string
	if err = s.db.QueryRowContext(ctx, "PRAGMA quick_check(1)").Scan(&check); err != nil {
		return nil, err
	}
	if check != "ok" {
		return nil, fmt.Errorf("legacy SQLite snapshot failed its integrity check: %s", check)
	}
	if s.mediaRoot, err = root.OpenRoot("media"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if s.importsRoot, err = root.OpenRoot("imported-images"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
}

const (
	database         = "studio.sqlite"
	snapshotAttempts = 5
	snapshots        = ".legacy-snapshots"
)

// snapshotDir returns the folder for database snapshots in a Studio data directory, as
// the runtime image has no /tmp.
func snapshotDir(dataDir string) (string, error) {
	dir := filepath.Join(dataDir, snapshots)
	return dir, os.MkdirAll(dir, 0o700)
}

// snapshot copies the database and then its WAL. A checkpoint during the copy only
// rewrites pages the copied WAL still holds; a WAL reset or a rewritten database header
// shows up as a changed header, so the copy is consistent when both headers held still.
func (s *source) snapshot() (bool, error) {
	before, err := state(s.root, false)
	if err != nil {
		return false, err
	}
	for _, name := range []string{database, database + "-wal"} {
		if err := copySnapshotFile(s.root, s.scratch, name); err != nil && !errors.Is(err, os.ErrNotExist) {
			return false, err
		}
	}
	after, err := state(s.root, false)
	return before == after, err
}

// libraryFiles are the files and folders of legacy's data folder that the Library reads.
var libraryFiles = []string{"guides", "history/prompt-instructions", "library/catalogue.json", "presets.json", "prompt-styles.json", "templates.json", "workflows"}

// fingerprint identifies the state of the legacy database in dir without copying it.
func fingerprint(dir string) (string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	out, err := state(root, true)
	if err != nil {
		return "", err
	}
	// The Library files the pass reads live beside the database and can change without it.
	for _, top := range libraryFiles {
		err = fs.WalkDir(root.FS(), top, func(name string, entry fs.DirEntry, err error) error {
			switch {
			case errors.Is(err, fs.ErrNotExist) && name == top:
				return nil
			case err != nil:
				return err
			case entry.IsDir():
				return nil
			}
			info, err := entry.Info()
			if err == nil {
				out += fmt.Sprintf("%s %d %d ", name, info.Size(), info.ModTime().UnixNano())
			}
			return err
		})
		if err != nil {
			return "", err
		}
	}
	return out, nil
}

// state reads the headers of the database and its WAL and, with stat, their sizes and
// modification times, which change with every write the headers miss.
func state(root *os.Root, stat bool) (string, error) {
	var out []byte
	for _, part := range []struct {
		name string
		size int
	}{{database, 100}, {database + "-wal", 32}} {
		file, err := root.Open(part.name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		info, err := file.Stat()
		if err == nil && !info.Mode().IsRegular() {
			err = fmt.Errorf("legacy %s must be a regular file", part.name)
		}
		if err == nil && stat {
			out = fmt.Appendf(out, "%d %d ", info.Size(), info.ModTime().UnixNano())
		}
		header := make([]byte, part.size)
		if err == nil {
			var n int
			n, err = io.ReadFull(file, header)
			header = header[:n]
			if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
				err = nil
			}
		}
		file.Close()
		if err != nil {
			return "", err
		}
		out = append(append(out, part.name...), header...)
	}
	return string(out), nil
}

func copySnapshotFile(root *os.Root, target, name string) error {
	input, err := root.Open(name)
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.OpenFile(filepath.Join(target, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(output, input)
	return errors.Join(err, output.Close())
}

func (s *source) close() {
	for _, root := range []*os.Root{s.mediaRoot, s.importsRoot} {
		if root != nil {
			root.Close()
		}
	}
	if s.db != nil {
		s.db.Close()
	}
	s.root.Close()
	if s.scratch != "" {
		os.RemoveAll(s.scratch)
	}
}

func (s *source) accounts(ctx context.Context) (legacyAccounts, error) {
	var store legacyAccounts
	var raw string
	err := s.db.QueryRowContext(ctx, "SELECT value FROM studio_documents WHERE name='accounts'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return store, nil
	}
	if err != nil {
		return store, err
	}
	err = json.Unmarshal([]byte(raw), &store)
	return store, err
}

// importedName matches legacy's importedImageFile: a Civitai import's original lies in the
// imported-images folder, named by its Civitai ID.
var importedName = regexp.MustCompile(`^civitai:([1-9][0-9]*)$`)

// mediaName validates a legacy media URL and returns its slash-separated path in the media
// folder, or for a Civitai import its media.LegacyImports path.
func (item legacyItem) mediaName() (string, error) {
	if match := importedName.FindStringSubmatch(item.ID); match != nil && item.URL == "/api/presets/"+match[1]+"/media" {
		ext := ".png"
		if item.Type == "video" {
			ext = ".mp4"
		}
		return media.LegacyImports + match[1] + ext, nil
	}
	u, err := url.Parse(item.URL)
	if err != nil || u.IsAbs() || u.Host != "" || u.Path != "/comfy/view" || u.Query().Get("type") != "media" {
		return "", os.ErrInvalid
	}
	name := u.Query().Get("filename")
	dir := u.Query().Get("subfolder")
	if name == "" || name != filepath.Base(name) || strings.ContainsAny(name, "/\\") ||
		(dir != "" && (!filepath.IsLocal(dir) || filepath.Clean(dir) != dir || strings.Contains(dir, "\\"))) {
		return "", os.ErrInvalid
	}
	for _, part := range strings.Split(dir, "/") {
		if strings.HasPrefix(part, ".") {
			return "", os.ErrInvalid
		}
	}
	return path.Join(dir, name), nil
}

// media opens a legacy original, or with open false only checks it.
func (s *source) media(name string, open bool) (*os.File, error) {
	root := s.mediaRoot
	if file, ok := strings.CutPrefix(name, media.LegacyImports); ok {
		root, name = s.importsRoot, file
	}
	if root == nil {
		return nil, os.ErrNotExist
	}
	name = filepath.FromSlash(name)
	if !open {
		info, err := root.Stat(name)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() || info.Size() == 0 {
			return nil, os.ErrInvalid
		}
		return nil, nil
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		file.Close()
		return nil, errors.Join(err, os.ErrInvalid)
	}
	return file, nil
}

type legacyAccounts struct {
	Accounts               []legacyAccount
	Profiles               map[string]legacyGroup
	DefaultAccessProfileID string
}

type legacyAccount struct {
	ID, Username, Role, AccessProfileID string
	Disabled                            bool
	OIDC                                struct{ Issuer, Subject string }
}

type legacyGroup struct {
	Name               string
	GenerationProfiles []string
	AllModels          bool
	Features           map[string]bool
}

type legacyItem struct {
	ID, JobID, OwnerID, Type, Status, URL, Title, Notes, Prompt, Negative, OriginalPrompt string
	Model, CreatedAt, GalleryAt, Rating, ParentItemID, ParentJobID                        string
	Width, Height                                                                         int
	Index                                                                                 json.RawMessage
	Uploaded                                                                              bool
	Source                                                                                struct{ URL string }
	Chat                                                                                  struct{ ConversationID string }
	Caption                                                                               struct {
		Text string
		Tags []any
	}
	DurationMS, PlaybackDurationMS float64
	Upscale                        struct {
		Status, URL, Engine, Quality string
		Width, Height                int
		Scale                        float64
	}
	Timing struct {
		RunMS   float64
		QueueMS *float64
	}
	Settings, Dream json.RawMessage
	ResultMetadata  struct{ Title, Notes string }
	ResultSet       struct {
		ID, Title, Caption, Source string
		Context                    struct{ Notes string }
	}
}

// outputIndex is the item's place among its job's outputs. Legacy reads it with Number, so
// it may be any number or a numeric string, and one that is not a whole number names no output.
func (item legacyItem) outputIndex() (int, bool) {
	var value any
	if json.Unmarshal(item.Index, &value) != nil {
		return 0, false
	}
	var n float64
	switch value := value.(type) {
	case float64:
		n = value
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		if err != nil {
			return 0, false
		}
		n = parsed
	default:
		return 0, false
	}
	if n != math.Trunc(n) || math.Abs(n) > 1<<53 {
		return 0, false
	}
	return int(n), true
}

func (s *source) hasTable(ctx context.Context, name string) (bool, error) {
	var exists bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)", name).Scan(&exists)
	return exists, err
}
