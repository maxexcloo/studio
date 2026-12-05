package mcp

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

func (s *service) signature(token, id, kind, expires string) string {
	h := hmac.New(sha256.New, s.key)
	h.Write([]byte(strings.Join([]string{token, id, kind, expires}, "\n")))
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

func (s *service) signed(p principal, id, kind string) string {
	exp := strconv.FormatInt(time.Now().Add(15*time.Minute).Unix(), 10)
	query := url.Values{"token": {p.tokenID}, "expires": {exp}, "sig": {s.signature(p.tokenID, id, kind, exp)}}
	return strings.TrimRight(s.PublicURL, "/") + "/mcp/media/" + id + "/" + kind + "?" + query.Encode()
}

func (s *service) result(ctx context.Context, v any) (any, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var data any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if err := decoder.Decode(&data); err != nil {
		return nil, err
	}
	p, _ := ctx.Value(authKey{}).(principal)
	return s.rewrite(p, data), nil
}

func (s *service) rewrite(p principal, value any) any {
	switch v := value.(type) {
	case string:
		if query, ok := strings.CutPrefix(v, "/api/gallery/export?"); ok {
			if values, err := url.ParseQuery(query); err == nil && values.Get("ids") != "" {
				return s.transferLink(p, "export", values.Get("ids"), 15*time.Minute)
			}
		}
		if name, ok := strings.CutPrefix(v, "/api/media/"); ok {
			id, kind, ok := strings.Cut(name, "/")
			if _, err := strconv.ParseInt(id, 10, 64); ok && err == nil && (kind == "file" || kind == "thumb") {
				return s.signed(p, id, kind)
			}
		}
	case []any:
		for i, item := range v {
			v[i] = s.rewrite(p, item)
		}
	case map[string]any:
		for key, item := range v {
			v[key] = s.rewrite(p, item)
		}
	}
	return value
}

func (s *service) asset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	values := r.URL.Query()
	token, expires, sig := values.Get("token"), values.Get("expires"), values.Get("sig")
	id, kind := r.PathValue("id"), r.PathValue("kind")
	exp, err := strconv.ParseInt(expires, 10, 64)
	itemID, idErr := strconv.ParseInt(id, 10, 64)
	if err != nil || idErr != nil || time.Now().Unix() >= exp || (kind != "file" && kind != "thumb") ||
		!hmac.Equal([]byte(sig), []byte(s.signature(token, id, kind, expires))) {
		http.NotFound(w, r)
		return
	}
	var account int64
	ctx := r.Context()
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT account_id FROM mcp_tokens WHERE id=?", token).Scan(&account)
	})
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if _, err := s.Store.EnabledAccount(ctx, account); err != nil {
		http.NotFound(w, r)
		return
	}
	m, err := s.Store.Media(ctx, account, itemID)
	if err != nil || m.DeletedAt != nil {
		http.NotFound(w, r)
		return
	}
	f, err := s.Media.Open(m, kind == "thumb")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	mime := m.MIME
	if kind == "thumb" {
		mime = "image/webp"
	}
	w.Header().Set("Content-Type", mime)
	http.ServeContent(w, r, path.Base(m.Path), time.Time{}, f)
}
