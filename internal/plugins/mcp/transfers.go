package mcp

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) transferLink(p principal, kind, object string, ttl time.Duration) string {
	expires := strconv.FormatInt(time.Now().Add(ttl).Unix(), 10)
	values := url.Values{"object": {object}, "token": {p.tokenID}, "expires": {expires},
		"sig": {s.signature(p.tokenID, object, kind, expires)}}
	return strings.TrimRight(s.PublicURL, "/") + "/mcp/" + kind + "?" + values.Encode()
}

func (s *service) verifyTransfer(w http.ResponseWriter, r *http.Request, kind, object string) (int64, int64, bool) {
	expires := r.URL.Query().Get("expires")
	deadline, err := strconv.ParseInt(expires, 10, 64)
	if err != nil || deadline <= time.Now().Unix() {
		http.NotFound(w, r)
		return 0, 0, false
	}
	account, ok := s.verifyLink(w, r, kind, object, expires)
	return account, deadline, ok
}

// verifyLink checks a link's signature and that the token that signed it still exists.
func (s *service) verifyLink(w http.ResponseWriter, r *http.Request, kind, object, expires string) (int64, bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	token, signature := r.URL.Query().Get("token"), r.URL.Query().Get("sig")
	if object == "" || len(object) > 2048 || !hmac.Equal([]byte(signature), []byte(s.signature(token, object, kind, expires))) {
		http.NotFound(w, r)
		return 0, false
	}
	var account int64
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), "SELECT account_id FROM mcp_tokens WHERE id=?", token).Scan(&account)
	})
	if err == nil {
		_, err = s.Store.EnabledAccount(r.Context(), account)
	}
	if err != nil {
		http.NotFound(w, r)
		return 0, false
	}
	return account, true
}

func (s *service) export(w http.ResponseWriter, r *http.Request) {
	object := r.URL.Query().Get("object")
	account, _, ok := s.verifyTransfer(w, r, "export", object)
	if !ok {
		return
	}
	var ids []int64
	for value := range strings.SplitSeq(object, ",") {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		ids = append(ids, id)
	}
	if !store.ValidSelection(ids) {
		http.NotFound(w, r)
		return
	}
	items, err := s.Store.VisibleMedia(r.Context(), account, ids)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	s.Media.Export(r.Context(), w, "Studio Export", media.Items(items))
}

func (s *service) uploadLink(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	p, ok := ctx.Value(authKey{}).(principal)
	if !ok || p.account.ID != a.ID {
		return nil, store.ErrForbidden
	}
	return map[string]string{"url": s.transferLink(p, "upload", rand.Text(), 15*time.Minute),
		"note": "Give the user this link: it opens a page to pick a file, or takes the file as a POST body."}, nil
}

// uploadPage is the upload link opened in a browser: a form, without script, that posts the
// chosen file back to the same link.
const uploadPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Upload to Studio</title></head><body><h1>Upload to Studio</h1>
<form method="post" enctype="multipart/form-data"><p><input type="file" name="file" accept="image/*,video/*" required></p>
<p><button type="submit">Upload</button></p></form></body></html>`

func (s *service) uploadForm(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.verifyTransfer(w, r, "upload", r.URL.Query().Get("object")); !ok {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; form-action 'self'")
	_, _ = io.WriteString(w, uploadPage)
}

func (s *service) upload(w http.ResponseWriter, r *http.Request) {
	nonce := r.URL.Query().Get("object")
	account, deadline, ok := s.verifyTransfer(w, r, "upload", nonce)
	if !ok {
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, media.MaxUpload)
	body, filename, page := r.Body, "", false
	if form, err := r.MultipartReader(); err == nil {
		part, err := form.NextPart()
		if err != nil {
			plugin.Problem(w, 422, "Upload an image or video")
			return
		}
		body, filename, page = part, part.FileName(), true
	}
	input, err := media.Upload(body, account, filename, store.Origin{Kind: "upload"})
	if err != nil {
		plugin.Problem(w, 422, "Upload an image or video")
		return
	}
	ctx := r.Context()
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM mcp_upload_claims WHERE expires_at<=?", time.Now().UnixMilli()); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT OR IGNORE INTO mcp_upload_claims VALUES (?,?) RETURNING nonce`, nonce, deadline*1000).Scan(&nonce)
	})
	if err != nil {
		input.Body.Close()
		if err == sql.ErrNoRows {
			http.NotFound(w, r)
		} else {
			plugin.Internal(w, err)
		}
		return
	}
	item, err := s.Media.Ingest(ctx, "mcp:"+nonce, input)
	if err != nil {
		// A failed upload leaves the link for another try.
		release := context.WithoutCancel(ctx)
		if err := s.Store.Write(release, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(release, "DELETE FROM mcp_upload_claims WHERE nonce=?", nonce)
			return err
		}); err != nil {
			slog.Error("Studio could not release an MCP upload link", "error", err)
		}
		plugin.Problem(w, 422, "Studio could not import this file")
		return
	}
	if page {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(201)
		_, _ = io.WriteString(w, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Uploaded to Studio</title></head><body><p>Uploaded to your Studio gallery. You can close this page.</p></body></html>`)
		return
	}
	plugin.JSON(w, 201, item)
}
