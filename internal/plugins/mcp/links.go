package mcp

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

func (s *service) signature(token, tokenHash, id, kind, expires string) string {
	h := hmac.New(sha256.New, s.key)
	h.Write([]byte(strings.Join([]string{token, tokenHash, id, kind, expires}, "\n")))
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

// signed links a result for as long as its token secret lasts: rotating or deleting the token, or
// deleting the media, revokes it.
func (s *service) signed(p principal, id, kind string) string {
	query := url.Values{"token": {p.tokenID}, "sig": {s.signature(p.tokenID, p.tokenHash, id, kind, "")}}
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

// appLink matches Studio's own gallery, viewer and storyboard paths, which a client opens on the public URL.
var appLink = regexp.MustCompile(`^/(images|videos|audio|storyboard)(/[0-9]+)?$`)

func (s *service) rewrite(p principal, value any) any {
	switch v := value.(type) {
	case string:
		if query, ok := strings.CutPrefix(v, "/api/gallery/export?"); ok {
			return s.transferLink(p, "export", query, 15*time.Minute)
		}
		if kind, ok := strings.CutPrefix(v, "/api/library/export/"); ok {
			return s.transferLink(p, "library", kind, 15*time.Minute)
		}
		if appLink.MatchString(v) {
			return strings.TrimRight(s.PublicURL, "/") + v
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

type assetLink struct {
	Token     string `json:"-" query:"token"`
	Signature string `json:"-" query:"sig"`
	Range     string `json:"-" header:"Range"`
}

func (s *service) asset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	id, kind := r.PathValue("id"), r.PathValue("kind")
	itemID, err := strconv.ParseInt(id, 10, 64)
	if err != nil || (kind != "file" && kind != "thumb") {
		http.NotFound(w, r)
		return
	}
	account, ok := s.verifyLink(w, r, kind, id, "")
	if !ok {
		return
	}
	ctx := r.Context()
	m, err := s.Store.Items.Media(ctx, account, itemID)
	if err != nil {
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
