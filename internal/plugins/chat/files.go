package chat

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// File is a PDF or text file attached to a message, as the message carries it.
type File struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	MIME string `json:"mime"`
	Size int64  `json:"size"`
}

const (
	pdf  = "application/pdf"
	text = "text/plain"
	// maxFile bounds an attached file, in bytes.
	maxFile = 32 << 20
)

var (
	errFile      = errors.New("Attach a PDF or a text file of up to 32 MB")
	errFiles     = errors.New("Attach up to 8 of your own files")
	errDocuments = errors.New("This text model cannot read PDFs")
)

type fileUpload struct {
	plugin.File
	Name string `json:"-" query:"name"`
}

// upload keeps a PDF or text file, its name in the query, for a message to attach.
func (s *service) upload(w http.ResponseWriter, r *http.Request, a store.Account) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxFile+1))
	if err != nil || len(data) > maxFile || len(data) == 0 || name == "" || len(name) > 255 {
		plugin.Problem(w, 400, errFile.Error())
		return
	}
	f := File{Name: name, Size: int64(len(data))}
	switch {
	case bytes.HasPrefix(data, []byte("%PDF-")):
		f.MIME = pdf
	case utf8.Valid(data):
		f.MIME = text
	default:
		plugin.Problem(w, 400, errFile.Error())
		return
	}
	now := time.Now().UnixMilli()
	clean := false
	if prev := s.lastCleaned.Load(); now-prev >= int64(time.Hour/time.Millisecond) {
		clean = s.lastCleaned.CompareAndSwap(prev, now)
	}
	err = s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		if clean {
			if err := clearUnattached(r.Context(), tx); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(r.Context(), `INSERT INTO chat_files(account_id,name,mime,data,created_at) VALUES (?,?,?,?,?) RETURNING id`,
			a.ID, f.Name, f.MIME, data, now).Scan(&f.ID)
	})
	if respond(w, err) {
		plugin.JSON(w, 201, f)
	}
}

// clearUnattached removes files uploaded over a day ago that no message attaches.
func clearUnattached(ctx context.Context, tx *sql.Tx) error {
	// One uncorrelated list of attached IDs, read once rather than once per file; a null ID would
	// make NOT IN match nothing.
	_, err := tx.ExecContext(ctx, `DELETE FROM chat_files WHERE created_at<? AND id NOT IN (SELECT f.value->>'id' FROM chat_messages m,
		json_each(m.value,'$.files') f WHERE m.value LIKE '%"files"%' AND f.value->>'id' IS NOT NULL)`, time.Now().Add(-24*time.Hour).UnixMilli())
	return err
}

func (s *service) file(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "fileId", "file")
	if !ok {
		return
	}
	f, data, err := s.fileData(r.Context(), a.ID, id)
	if !respond(w, err) {
		return
	}
	w.Header().Set("Content-Type", f.MIME+map[string]string{text: "; charset=utf-8"}[f.MIME])
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": f.Name}))
	if f.MIME == pdf {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	_, _ = w.Write(data)
}

func (s *service) fileData(ctx context.Context, account, id int64) (File, []byte, error) {
	f := File{ID: id}
	var data []byte
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT name,mime,data FROM chat_files WHERE id=? AND account_id=?`, id, account).Scan(&f.Name, &f.MIME, &data)
	})
	f.Size = int64(len(data))
	return f, data, err
}

// attachedFiles reads the files a message attaches, up to 8 of the account's own.
func (s *service) attachedFiles(ctx context.Context, account int64, ids []int64) ([]File, error) {
	if len(ids) > 8 {
		return nil, errFiles
	}
	if len(ids) == 0 {
		return nil, nil
	}
	for i, id := range ids {
		if slices.Contains(ids[:i], id) {
			return nil, errFiles
		}
	}
	rawIDs, _ := json.Marshal(ids)
	found := map[int64]File{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,mime,length(data) FROM chat_files
			WHERE account_id=? AND id IN (SELECT value FROM json_each(?))`, account, string(rawIDs))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f File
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
	out := make([]File, 0, len(ids))
	for _, id := range ids {
		f, ok := found[id]
		if !ok {
			return nil, errFiles
		}
		out = append(out, f)
	}
	return out, nil
}

// withFiles gives a message its files as its model reads them: as file parts on a model that
// reads documents, else text files inline after its text and PDFs named as unreadable.
func (s *service) withFiles(ctx context.Context, account int64, m *Message, documents bool) error {
	if len(m.Files) == 0 {
		return nil
	}
	ids := make([]int64, len(m.Files))
	for i, ref := range m.Files {
		ids[i] = ref.ID
	}
	rawIDs, _ := json.Marshal(ids)
	type loaded struct {
		file File
		data []byte
	}
	found := map[int64]loaded{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,name,mime,data FROM chat_files
			WHERE account_id=? AND id IN (SELECT value FROM json_each(?))`, account, string(rawIDs))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f File
			var data []byte
			if err := rows.Scan(&f.ID, &f.Name, &f.MIME, &data); err != nil {
				return err
			}
			f.Size = int64(len(data))
			found[f.ID] = loaded{f, data}
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	for _, ref := range m.Files {
		entry, ok := found[ref.ID]
		if !ok {
			continue
		}
		f, data := entry.file, entry.data
		switch {
		case documents:
			m.ChatMessage.Files = append(m.ChatMessage.Files, radiance.File{Name: f.Name, MIME: f.MIME, Data: data})
		case f.MIME == text:
			m.ChatMessage.Content += "\n\n" + f.Name + ":\n```\n" + string(data) + "\n```"
		default:
			m.ChatMessage.Content += "\n\n(" + f.Name + " is a PDF this model cannot read.)"
		}
	}
	return nil
}
