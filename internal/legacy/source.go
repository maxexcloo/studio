package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type source struct {
	db        *sql.DB
	root      *os.Root
	mediaRoot *os.Root
	scratch   string
}

func openSource(ctx context.Context, dir string) (_ *source, err error) {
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
	const database = "studio.sqlite"
	info, err := root.Stat(database)
	if err != nil {
		return nil, fmt.Errorf("read legacy studio.sqlite: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("legacy studio.sqlite must be a regular file")
	}
	u := url.URL{Scheme: "file", Path: filepath.Join(absolute, database), RawQuery: "mode=ro&immutable=1"}
	wal, err := root.Stat(database + "-wal")
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if wal != nil && !wal.Mode().IsRegular() {
		return nil, errors.New("legacy studio.sqlite-wal must be a regular file")
	}
	if wal != nil && wal.Size() > 0 {
		// SQLite may need to rebuild shared memory to see committed WAL rows.
		s.scratch, err = os.MkdirTemp("", "studio-legacy-")
		if err != nil {
			return nil, err
		}
		for _, name := range []string{database, database + "-wal"} {
			if err = copySnapshotFile(root, s.scratch, name); err != nil {
				return nil, fmt.Errorf("prepare legacy SQLite snapshot: %w", err)
			}
		}
		u.Path = filepath.Join(s.scratch, database)
		u.RawQuery = "mode=ro"
	}
	s.db, err = sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	s.db.SetMaxOpenConns(1)
	if err = s.db.PingContext(ctx); err != nil {
		return nil, err
	}
	s.mediaRoot, err = root.OpenRoot("media")
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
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
	if s.mediaRoot != nil {
		s.mediaRoot.Close()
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

func (s *source) media(raw string) (*os.File, error) {
	u, err := url.Parse(raw)
	if err != nil || u.IsAbs() || u.Host != "" || u.Path != "/comfy/view" || u.Query().Get("type") != "media" {
		return nil, os.ErrInvalid
	}
	name := u.Query().Get("filename")
	dir := u.Query().Get("subfolder")
	if name == "" || name != filepath.Base(name) || strings.ContainsAny(name, "/\\") ||
		(dir != "" && (!filepath.IsLocal(dir) || filepath.Clean(dir) != dir || strings.Contains(dir, "\\"))) {
		return nil, os.ErrInvalid
	}
	for _, part := range strings.Split(dir, "/") {
		if strings.HasPrefix(part, ".") {
			return nil, os.ErrInvalid
		}
	}
	if s.mediaRoot == nil {
		return nil, os.ErrNotExist
	}
	file, err := s.mediaRoot.Open(filepath.Join(dir, name))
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
	Uploaded                                                                              bool
	Source                                                                                struct{ URL string }
	DurationMS, PlaybackDurationMS                                                        float64
	Settings, Dream                                                                       json.RawMessage
	ResultMetadata                                                                        struct{ Title, Notes string }
	ResultSet                                                                             struct {
		ID, Title, Caption string
		Context            struct{ Notes string }
	}
}

func (s *source) hasTable(ctx context.Context, name string) (bool, error) {
	var exists bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)", name).Scan(&exists)
	return exists, err
}
