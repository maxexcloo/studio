package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type source struct {
	db        *sql.DB
	root      *os.Root
	mediaRoot *os.Root
}

func openSource(ctx context.Context, dir string) (*source, error) {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(absolute)
	if err != nil {
		return nil, err
	}
	info, err := root.Stat("studio.sqlite")
	if err != nil || !info.Mode().IsRegular() {
		root.Close()
		return nil, fmt.Errorf("legacy studio.sqlite must be a regular file: %w", errors.Join(err, os.ErrInvalid))
	}
	u := url.URL{Scheme: "file", Path: filepath.Join(absolute, "studio.sqlite"), RawQuery: "mode=ro&immutable=1"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		root.Close()
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		root.Close()
		return nil, err
	}
	mediaRoot, err := root.OpenRoot("media")
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		db.Close()
		root.Close()
		return nil, err
	}
	return &source{db: db, root: root, mediaRoot: mediaRoot}, nil
}

func (s *source) close() {
	if s.mediaRoot != nil {
		s.mediaRoot.Close()
	}
	s.db.Close()
	s.root.Close()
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
