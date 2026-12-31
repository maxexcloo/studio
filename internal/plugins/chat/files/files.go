package files

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

const (
	PDF  = "application/pdf"
	Text = "text/plain"
	// maxFile bounds an attached file, in bytes.
	maxFile = 32 << 20
)

var (
	errFile      = errors.New("Attach a PDF or a text file of up to 32 MB")
	ErrFiles     = errors.New("Attach up to 8 of your own files")
	ErrGone      = errors.New("A file attached over a day ago is no longer kept. Attach it again")
	ErrDocuments = errors.New("This text model cannot read PDFs")
)

// respond answers with an error as Chat's other routes do.
func respond(w http.ResponseWriter, err error) bool {
	return plugin.Respond(w, assistant.Answer(plugin.Missing(err, wire.NotFound)), "")
}

// Upload keeps a PDF or text file, its name in the query, for a message to attach.
func (s *Service) Upload(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxFile+1))
	if err != nil || len(data) > maxFile || len(data) == 0 || name == "" || len(name) > 255 {
		plugin.Problem(w, 400, errFile.Error())
		return
	}
	f := wire.File{Name: name, Size: int64(len(data))}
	switch {
	case bytes.HasPrefix(data, []byte("%PDF-")):
		f.MIME = PDF
	case utf8.Valid(data):
		f.MIME = Text
	default:
		plugin.Problem(w, 400, errFile.Error())
		return
	}
	now := time.Now()
	if prev := s.lastCleaned.Load(); now.UnixMilli()-prev >= time.Hour.Milliseconds() && s.lastCleaned.CompareAndSwap(prev, now.UnixMilli()) {
		if err := s.Store.Write(r.Context(), func(tx *sql.Tx) error { return ClearUnattached(r.Context(), tx) }); !respond(w, err) {
			return
		}
		s.Sweep(r.Context())
	}
	if f.ID, err = s.keepFile(r.Context(), a.ID, f, data, now); respond(w, err) {
		plugin.JSON(w, 201, f)
	}
}

// ClearUnattached removes files uploaded over a day ago that no message attaches.
func ClearUnattached(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM chat_files WHERE created_at<?
		AND NOT EXISTS (SELECT 1 FROM chat_message_files m WHERE m.file_id=chat_files.id)`, time.Now().Add(-24*time.Hour).UnixMilli())
	return err
}

func (s *Service) Serve(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	id, ok := plugin.PathID(w, r, "fileId", "file")
	if !ok {
		return
	}
	var f storedFile
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return f.scan(tx.QueryRowContext(r.Context(), "SELECT "+storedFields+" FROM chat_files WHERE id=? AND account_id=?", id, a.ID))
	})
	if !respond(w, err) {
		return
	}
	content, err := s.openFile(f)
	if errors.Is(err, fs.ErrNotExist) {
		slog.Error("A chat file is missing from disk", "file", f.ID, "error", err)
		plugin.Problem(w, http.StatusNotFound, "Chat file not found")
		return
	}
	if !respond(w, err) {
		return
	}
	defer content.Close()
	w.Header().Set("Content-Type", f.MIME+map[string]string{Text: "; charset=utf-8"}[f.MIME])
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": f.Name}))
	if f.MIME == PDF {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	// A file never changes, but another account on this browser may not read it.
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Vary", "Cookie")
	w.Header().Set("ETag", `"`+cmp.Or(f.hash, hashOf(f.data))+`"`)
	http.ServeContent(w, r, "", time.Time{}, content)
}

// Attached reads the files a message attaches, up to 8 of the account's own.
func (s *Service) Attached(ctx context.Context, account int64, ids []int64) ([]wire.File, error) {
	if len(ids) > 8 {
		return nil, ErrFiles
	}
	if len(ids) == 0 {
		return nil, nil
	}
	for i, id := range ids {
		if slices.Contains(ids[:i], id) {
			return nil, ErrFiles
		}
	}
	rawIDs, _ := json.Marshal(ids)
	found := map[int64]wire.File{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,mime,iif(hash='',length(data),size) FROM chat_files
			WHERE account_id=? AND id IN (SELECT value FROM json_each(?))`, account, string(rawIDs))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f wire.File
			if err := rows.Scan(&f.ID, &f.Name, &f.MIME, &f.Size); err != nil {
				return err
			}
			found[f.ID] = f
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	out := make([]wire.File, 0, len(ids))
	for _, id := range ids {
		f, ok := found[id]
		if !ok {
			return nil, ErrGone
		}
		out = append(out, f)
	}
	return out, nil
}

// AddTo gives a message its files as its model reads them: as file parts on a model that
// reads documents, else text files inline after its text and PDFs named as unreadable.
func (s *Service) AddTo(ctx context.Context, account int64, m *wire.Message, documents bool) error {
	if len(m.Files) == 0 {
		return nil
	}
	ids := make([]int64, len(m.Files))
	for i, ref := range m.Files {
		ids[i] = ref.ID
	}
	rawIDs, _ := json.Marshal(ids)
	found := map[int64]storedFile{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+storedFields+` FROM chat_files
			WHERE account_id=? AND id IN (SELECT value FROM json_each(?))`, account, string(rawIDs))
		if err != nil {
			return err
		}
		_, err = database.Collect(rows, func(rows *sql.Rows) (f storedFile, err error) {
			err = f.scan(rows)
			found[f.ID] = f
			return f, err
		})
		return err
	})
	if err != nil {
		return err
	}
	for _, ref := range m.Files {
		f, ok := found[ref.ID]
		if !ok {
			continue
		}
		if !documents && f.MIME != Text {
			m.ChatMessage.Content += "\n\n(" + f.Name + " is a PDF this model cannot read.)"
			continue
		}
		data, err := s.readFile(f)
		if errors.Is(err, fs.ErrNotExist) {
			// The rest of the chat still gets its reply.
			slog.Error("A chat file is missing from disk", "file", f.ID, "error", err)
			m.ChatMessage.Content += "\n\n(" + f.Name + " is no longer in Studio.)"
			continue
		}
		if err != nil {
			return err
		}
		if documents {
			m.ChatMessage.Files = append(m.ChatMessage.Files, radiance.File{Name: f.Name, MIME: f.MIME, Data: data})
		} else {
			m.ChatMessage.Content += "\n\n" + f.Name + ":\n```\n" + string(data) + "\n```"
		}
	}
	return nil
}
