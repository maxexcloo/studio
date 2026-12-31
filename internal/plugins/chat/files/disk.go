package files

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"time"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Attached files are kept in chat-files in Studio's data directory, each named by its SHA-256, so the
// same file is there once however many messages, chats or accounts attach it. One uploaded before
// they were, or to a Studio without a data directory, as some tests start, is in its row instead.
//
// Rows go in many ways, by the triggers in Chat's migrations and an account's erasing among them, so
// Clear compares the folder with the rows and removes the files none has.

// storedFile is a file as its row holds it: on disk under hash, or as data where that is empty.
type storedFile struct {
	wire.File
	hash string
	data []byte
}

const storedFields = "id,name,mime,iif(hash='',length(data),size),hash,iif(hash='',data,NULL)"

func (f *storedFile) scan(row interface{ Scan(...any) error }) error {
	return row.Scan(&f.ID, &f.Name, &f.MIME, &f.Size, &f.hash, &f.data)
}

func hashOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (s *Service) filePath(hash string) string {
	return filepath.Join(s.DataDir, "chat-files", hash)
}

// inline is a file kept in its row, read as one on disk is.
type inline struct{ *bytes.Reader }

func (inline) Close() error { return nil }

func (s *Service) openFile(f storedFile) (io.ReadSeekCloser, error) {
	if f.hash == "" {
		return inline{bytes.NewReader(f.data)}, nil
	}
	return os.Open(s.filePath(f.hash))
}

func (s *Service) readFile(f storedFile) ([]byte, error) {
	if f.hash == "" {
		return f.data, nil
	}
	return os.ReadFile(s.filePath(f.hash))
}

// keepFile saves an uploaded file and returns its ID.
func (s *Service) keepFile(ctx context.Context, account int64, f wire.File, data []byte, now time.Time) (id int64, err error) {
	hash, held := "", data
	if s.DataDir != "" {
		s.disk.Lock()
		defer s.disk.Unlock()
		hash, held = hashOf(data), []byte{}
		if err := writeFile(s.filePath(hash), data); err != nil {
			return 0, err
		}
	}
	return id, s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO chat_files(account_id,name,mime,data,hash,size,created_at) VALUES (?,?,?,?,?,?,?) RETURNING id`,
			account, f.Name, f.MIME, held, hash, f.Size, now.UnixMilli()).Scan(&id)
	})
}

// writeFile puts data at path whole or not at all, unless it is there already.
func writeFile(path string, data []byte) error {
	if held, err := os.Stat(path); err == nil && held.Size() == int64(len(data)) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	file, err := os.OpenFile(path+".part", os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}
	return os.Rename(path+".part", path)
}

// Tidy clears files nothing attaches, and from disk those whose rows went, each minute.
func (s *Service) Tidy(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.Clear(ctx)
		}
	}
}

// Clear removes the files uploaded over a day ago that no message attaches, then sweeps the disk.
func (s *Service) Clear(ctx context.Context) {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM chat_files WHERE created_at<?
			AND NOT EXISTS (SELECT 1 FROM chat_message_files m WHERE m.file_id=chat_files.id)`, time.Now().Add(-24*time.Hour).UnixMilli())
		return err
	}); err != nil && ctx.Err() == nil {
		slog.Warn("Clear chat files nothing attaches", "error", err)
	}
	s.sweep(ctx)
}

// diskName matches the names of files on disk, a cut-short write's included.
var diskName = regexp.MustCompile(`^([0-9a-f]{64})(\.part)?$`)

// sweep removes from disk the files no row has any more. One that can't go now goes next time.
func (s *Service) sweep(ctx context.Context) {
	if s.DataDir == "" {
		return
	}
	// No file is written before its row while this is held.
	s.disk.Lock()
	defer s.disk.Unlock()
	entries, err := os.ReadDir(filepath.Join(s.DataDir, "chat-files"))
	if errors.Is(err, fs.ErrNotExist) || err == nil && len(entries) == 0 {
		return
	}
	held := map[string]bool{}
	if err == nil {
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT DISTINCT hash FROM chat_files WHERE hash<>''")
			if err != nil {
				return err
			}
			_, err = database.Collect(rows, func(rows *sql.Rows) (hash string, err error) {
				err = rows.Scan(&hash)
				held[hash] = true
				return hash, err
			})
			return err
		})
	}
	if err != nil {
		slog.Warn("Look for unused chat files", "error", err)
		return
	}
	for _, entry := range entries {
		name := diskName.FindStringSubmatch(entry.Name())
		if name == nil || held[name[1]] && name[2] == "" {
			continue
		}
		if err := os.Remove(filepath.Join(s.DataDir, "chat-files", entry.Name())); err != nil {
			slog.Warn("Remove an unused chat file", "error", err)
		}
	}
}
