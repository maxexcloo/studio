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
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// transferQuery is the query of a link transferLink signs.
type transferQuery struct {
	Object    string `json:"-" query:"object"`
	Token     string `json:"-" query:"token"`
	Expires   string `json:"-" query:"expires"`
	Signature string `json:"-" query:"sig"`
}

type linkUpload struct {
	plugin.File
	transferQuery
	ContentType string `json:"-" header:"Content-Type"`
}

func (s *service) transferLink(p principal, kind, object string, ttl time.Duration) string {
	expires := strconv.FormatInt(time.Now().Add(ttl).Unix(), 10)
	values := url.Values{"object": {object}, "token": {p.tokenID}, "expires": {expires},
		"sig": {s.signature(p.tokenID, p.tokenHash, object, kind, expires)}}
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

// verifyLink checks a link's signature against the token's current secret.
func (s *service) verifyLink(w http.ResponseWriter, r *http.Request, kind, object, expires string) (int64, bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	token, signature := r.URL.Query().Get("token"), r.URL.Query().Get("sig")
	if object == "" || len(object) > 2048 || token == "" || signature == "" {
		http.NotFound(w, r)
		return 0, false
	}
	var account int64
	var tokenHash string
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), "SELECT account_id, token_hash FROM mcp_tokens WHERE id=?", token).Scan(&account, &tokenHash)
	})
	if err != nil || !hmac.Equal([]byte(signature), []byte(s.signature(token, tokenHash, object, kind, expires))) {
		http.NotFound(w, r)
		return 0, false
	}
	if _, err := s.Store.Accounts.EnabledAccount(r.Context(), account); err != nil {
		http.NotFound(w, r)
		return 0, false
	}
	return account, true
}

func (s *service) export(w http.ResponseWriter, r *http.Request) {
	object := r.URL.Query().Get("object")
	id, _, ok := s.verifyTransfer(w, r, "export", object)
	if !ok {
		return
	}
	account, err := s.Store.Accounts.EnabledAccount(r.Context(), id)
	if err != nil || s.Admin == nil || s.Admin.Export == nil {
		http.NotFound(w, r)
		return
	}
	// The link carries the export route's own query, so it packs what the screens' export would.
	r = r.Clone(r.Context())
	r.URL.RawQuery = object
	s.Admin.Export(w, r, account)
}

// libraryExport serves a Library collection's records to the account whose token signed the link.
func (s *service) libraryExport(w http.ResponseWriter, r *http.Request) {
	kind := r.URL.Query().Get("object")
	id, _, ok := s.verifyTransfer(w, r, "library", kind)
	if !ok {
		return
	}
	account, err := s.Store.Accounts.EnabledAccount(r.Context(), id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	r.SetPathValue("kind", kind)
	s.Library().Export(w, r, account)
}

func (s *service) uploadLink(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	p, ok := ctx.Value(authKey{}).(principal)
	if !ok || p.account.ID != a.ID {
		return nil, accounts.ErrForbidden
	}
	var args struct {
		Upload string `json:"upload"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Upload != "" {
		found, err := s.Store.Items.IngestedMedia(ctx, a.ID, []string{"mcp:" + args.Upload})
		if err != nil {
			return nil, err
		}
		id, ok := found["mcp:"+args.Upload]
		if !ok {
			return nil, plugin.ToolError{Message: "Nothing has been uploaded to that link yet"}
		}
		return map[string]int64{"id": id}, nil
	}
	upload := rand.Text()
	return map[string]string{"url": s.transferLink(p, "upload", upload, 15*time.Minute), "upload": upload,
		"note": "Give the user this link: it opens a page to pick a file, or takes the file as a POST body; then pass upload back for the file's media ID."}, nil
}

// uploadPage answers the upload link opened in a browser, without script: a line of what happened
// and, while the link still takes a file, a form that posts the chosen file back to it.
func uploadPage(w http.ResponseWriter, status int, message string, form bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; form-action 'self'")
	w.WriteHeader(status)
	page := `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>Upload to Studio</title></head><body><h1>Upload to Studio</h1>`
	if message != "" {
		page += "<p>" + message + "</p>"
	}
	if form {
		page += `<form method="post" enctype="multipart/form-data"><p><input type="file" name="file" accept="image/*,video/*" required></p>
<p><button type="submit">Upload</button></p></form>`
	}
	_, _ = io.WriteString(w, page+"</body></html>")
}

const uploadSpent = "This link has expired or was already used. Ask the chat for a new one."

func expired(r *http.Request) bool {
	deadline, err := strconv.ParseInt(r.URL.Query().Get("expires"), 10, 64)
	return err == nil && deadline <= time.Now().Unix()
}

func (s *service) uploadForm(w http.ResponseWriter, r *http.Request) {
	nonce := r.URL.Query().Get("object")
	if expired(r) {
		uploadPage(w, 404, uploadSpent, false)
		return
	}
	if _, _, ok := s.verifyTransfer(w, r, "upload", nonce); !ok {
		return
	}
	used := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), "SELECT nonce FROM mcp_upload_claims WHERE nonce=?", nonce).Scan(&nonce)
	}) == nil
	if used {
		uploadPage(w, 404, uploadSpent, false)
		return
	}
	uploadPage(w, 200, "", true)
}

func (s *service) upload(w http.ResponseWriter, r *http.Request) {
	nonce := r.URL.Query().Get("object")
	// A browser's form reads its answer as a page; a client posting the file reads JSON.
	page := strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data")
	problem := func(status int, message string, retry bool) {
		if page {
			uploadPage(w, status, message, retry)
		} else if status == 404 {
			http.NotFound(w, r)
		} else {
			plugin.Problem(w, status, message)
		}
	}
	if page && expired(r) {
		uploadPage(w, 404, uploadSpent, false)
		return
	}
	account, deadline, ok := s.verifyTransfer(w, r, "upload", nonce)
	if !ok {
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, media.MaxUpload)
	body, filename := r.Body, ""
	if form, err := r.MultipartReader(); err == nil {
		part, err := form.NextPart()
		if err != nil {
			problem(422, "Upload an image or video", true)
			return
		}
		body, filename = part, part.FileName()
	}
	input, err := media.Upload(body, account, filename, provenance.Origin{Kind: "upload"})
	if err != nil {
		problem(422, "Upload an image or video", true)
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
			problem(404, uploadSpent, false)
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
		problem(422, "Studio could not import this file", true)
		return
	}
	if page {
		uploadPage(w, 201, "Uploaded to your Studio gallery. You can close this page.", false)
		return
	}
	plugin.JSON(w, 201, item)
}
