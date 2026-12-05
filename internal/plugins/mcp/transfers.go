package mcp

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"io"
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

func (s *service) verifyTransfer(w http.ResponseWriter, r *http.Request, kind string) (int64, string, int64, bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	values := r.URL.Query()
	token, object, expires, signature := values.Get("token"), values.Get("object"), values.Get("expires"), values.Get("sig")
	deadline, err := strconv.ParseInt(expires, 10, 64)
	if err != nil || deadline <= time.Now().Unix() || object == "" || len(object) > 2048 ||
		!hmac.Equal([]byte(signature), []byte(s.signature(token, object, kind, expires))) {
		http.NotFound(w, r)
		return 0, "", 0, false
	}
	var account int64
	err = s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), "SELECT account_id FROM mcp_tokens WHERE id=?", token).Scan(&account)
	})
	if err == nil {
		_, err = s.Store.EnabledAccount(r.Context(), account)
	}
	if err != nil {
		http.NotFound(w, r)
		return 0, "", 0, false
	}
	return account, object, deadline, true
}

func (s *service) export(w http.ResponseWriter, r *http.Request) {
	account, object, _, ok := s.verifyTransfer(w, r, "export")
	if !ok {
		return
	}
	ids := strings.Split(object, ",")
	if len(ids) == 0 || len(ids) > 50 {
		http.NotFound(w, r)
		return
	}
	items := make([]store.Media, 0, len(ids))
	for _, value := range ids {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			http.NotFound(w, r)
			return
		}
		item, err := s.Store.Media(r.Context(), account, id)
		if err != nil || item.DeletedAt != nil || item.Hidden {
			http.NotFound(w, r)
			return
		}
		items = append(items, item)
	}
	s.Media.Export(r.Context(), w, items)
}

func (s *service) uploadLink(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
	p, ok := ctx.Value(authKey{}).(principal)
	if !ok || p.account.ID != a.ID {
		return nil, store.ErrForbidden
	}
	return map[string]string{"method": "POST", "url": s.transferLink(p, "upload", rand.Text(), 5*time.Minute)}, nil
}

type incoming struct {
	io.Reader
	io.Closer
}

func (s *service) upload(w http.ResponseWriter, r *http.Request) {
	account, nonce, deadline, ok := s.verifyTransfer(w, r, "upload")
	if !ok {
		return
	}
	limited := http.MaxBytesReader(w, r.Body, 128<<20)
	defer limited.Close()
	reader := bufio.NewReader(limited)
	sample, _ := reader.Peek(512)
	mime := http.DetectContentType(sample)
	kind, _, _ := strings.Cut(mime, "/")
	if kind != "image" && kind != "video" {
		plugin.Problem(w, 422, "Upload an image or video")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM mcp_upload_claims WHERE expires_at<=?", time.Now().Unix()); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT OR IGNORE INTO mcp_upload_claims VALUES (?,?) RETURNING nonce`, nonce, deadline).Scan(&nonce)
	})
	if err == sql.ErrNoRows {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	item, err := s.Media.Ingest(ctx, "mcp:"+nonce, media.Input{
		Record: store.Media{AccountID: account, Kind: kind, MIME: mime, Source: "upload", Params: []byte("{}")},
		Body:   incoming{Reader: reader, Closer: limited},
	})
	if err != nil {
		plugin.Problem(w, 422, "Studio could not import this file")
		return
	}
	plugin.JSON(w, 201, item)
}
