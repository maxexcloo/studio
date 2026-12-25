package mcp

import (
	"bytes"
	"cmp"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// MaxTokenName bounds a token's name, in bytes.
const MaxTokenName = 100

type token struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	CreatedAt int64  `json:"createdAt"`
	// Kept says Studio holds the token, so its account can see it again.
	Kept bool `json:"kept"`
}

// sealer encrypts stored tokens with a key derived from the signing key.
func (s *service) sealer() (cipher.AEAD, error) {
	h := hmac.New(sha256.New, s.key)
	h.Write([]byte("studio mcp stored token"))
	block, err := aes.NewCipher(h.Sum(nil))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// seal encrypts a token's secret, bound to its ID.
func (s *service) seal(id, secret string) ([]byte, error) {
	aead, err := s.sealer()
	if err != nil {
		return nil, err
	}
	return aead.Seal(nil, nil, []byte(secret), []byte(id)), nil
}

type principal struct {
	account   store.Account
	tokenID   string
	tokenHash string
	// client is the name the MCP client gave at initialise, such as LibreChat.
	client string
	// initialize marks the request that opens a session and receives the instructions.
	initialize bool
	// conversation and turn are the client's, when it sends them, such as LibreChat's.
	conversation, turn string
}

// origin names the work the client asks for: its conversation (else the token) and, with a turn,
// a run per turn.
func (p principal) origin() (store.Origin, string) {
	from := store.Origin{Kind: "mcp", Ref: cmp.Or(p.conversation, p.tokenID), Detail: p.client}
	if p.conversation == "" || p.turn == "" {
		return from, ""
	}
	return from, p.conversation + ":" + p.turn
}

type authKey struct{}

func digest(value string) string {
	h := sha256.Sum256([]byte(value))
	return hex.EncodeToString(h[:])
}

func (s *service) tokens(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		list := []token{}
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT id,label,created_at,sealed IS NOT NULL FROM mcp_tokens WHERE account_id=? ORDER BY created_at DESC,id", a.ID)
			if err != nil {
				return err
			}
			list, err = store.Collect(rows, func(rows *sql.Rows) (token, error) {
				var t token
				err := rows.Scan(&t.ID, &t.Label, &t.CreatedAt, &t.Kept)
				return t, err
			})
			return err
		})
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		plugin.JSON(w, 200, list)
	case http.MethodPost:
		var args struct{ Label string }
		if !plugin.Decode(w, r, &args) {
			return
		}
		args.Label = strings.TrimSpace(args.Label)
		if args.Label == "" || len(args.Label) > MaxTokenName {
			plugin.Problem(w, 400, "Provide a token name")
			return
		}
		t := token{rand.Text(), args.Label, time.Now().UnixMilli(), true}
		secret := "studio_mcp_" + rand.Text() + rand.Text()
		sealed, err := s.seal(t.ID, secret)
		if err == nil {
			err = s.Store.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "INSERT INTO mcp_tokens(id,account_id,label,token_hash,created_at,sealed) VALUES(?,?,?,?,?,?)", t.ID, a.ID, t.Label, digest(secret), t.CreatedAt, sealed)
				return err
			})
		}
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		s.Publish(a.ID, "token.changed", t)
		plugin.JSON(w, 201, struct {
			token
			Bearer string `json:"token"`
		}{t, secret})
	case http.MethodDelete:
		id := r.PathValue("id")
		err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "DELETE FROM mcp_tokens WHERE id=? AND account_id=? RETURNING id", id, a.ID).Scan(&id)
		})
		if errors.Is(err, sql.ErrNoRows) {
			plugin.Problem(w, 404, "Token not found")
			return
		}
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		s.Publish(a.ID, "token.changed", map[string]string{"id": id})
		w.WriteHeader(204)
	}
}

// rotate gives a token a new secret in place, so the old one stops working at once.
func (s *service) rotate(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	t := token{ID: r.PathValue("id"), Kept: true}
	secret := "studio_mcp_" + rand.Text() + rand.Text()
	sealed, err := s.seal(t.ID, secret)
	if err == nil {
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "UPDATE mcp_tokens SET token_hash=?,sealed=? WHERE id=? AND account_id=? RETURNING label,created_at",
				digest(secret), sealed, t.ID, a.ID).Scan(&t.Label, &t.CreatedAt)
		})
	}
	if errors.Is(err, sql.ErrNoRows) {
		plugin.Problem(w, 404, "Token not found")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "token.changed", t)
	plugin.JSON(w, 200, struct {
		token
		Bearer string `json:"token"`
	}{t, secret})
}

// secret shows a token again to its own account.
func (s *service) secret(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	id := r.PathValue("id")
	var sealed []byte
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT sealed FROM mcp_tokens WHERE id=? AND account_id=? AND sealed IS NOT NULL", id, a.ID).Scan(&sealed)
	})
	var secret []byte
	if err == nil {
		var aead cipher.AEAD
		if aead, err = s.sealer(); err == nil {
			secret, err = aead.Open(nil, nil, sealed, []byte(id))
		}
	}
	if errors.Is(err, sql.ErrNoRows) {
		plugin.Problem(w, 404, "Token not found")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	plugin.JSON(w, 200, struct {
		Bearer string `json:"token"`
	}{string(secret)})
}

// clientIDs are the conversation and turn IDs Studio keeps from a client, such as LibreChat's UUIDs.
var clientIDs = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// clientID is a client's conversation or turn ID, or "" for one Studio doesn't keep, such as a
// placeholder the client left unfilled.
func clientID(value string) string {
	if !clientIDs.MatchString(value) {
		return ""
	}
	return value
}

func (s *service) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if origin := r.Header.Get("Origin"); origin != "" && origin != strings.TrimRight(s.PublicURL, "/") {
			plugin.Problem(w, 403, "Invalid MCP origin")
			return
		}
		p := principal{conversation: clientID(r.Header.Get("X-Studio-Conversation-Id")), turn: clientID(r.Header.Get("X-Studio-Turn-Id"))}
		var id int64
		header := strings.Fields(r.Header.Get("Authorization"))
		if len(header) != 2 || !strings.EqualFold(header[0], "Bearer") || !strings.HasPrefix(header[1], "studio_mcp_") {
			w.Header().Set("WWW-Authenticate", "Bearer")
			plugin.Problem(w, 401, "Studio MCP bearer token required")
			return
		}
		p.tokenHash = digest(header[1])
		err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(r.Context(), "SELECT id,account_id,client FROM mcp_tokens WHERE token_hash=?", p.tokenHash).Scan(&p.tokenID, &id, &p.client)
		})
		if err == nil {
			p.account, err = s.Store.EnabledAccount(r.Context(), id)
		}
		if errors.Is(err, sql.ErrNoRows) {
			w.Header().Set("WWW-Authenticate", "Bearer")
			plugin.Problem(w, 401, "Studio MCP bearer token required")
			return
		}
		if err != nil {
			plugin.Internal(w, err)
			return
		}
		body, ok := requestBody(w, r)
		if !ok {
			return
		}
		client, initialize := clientName(body)
		p.initialize = initialize
		if client != "" && client != p.client {
			p.client = client
			err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
				_, err := tx.ExecContext(r.Context(), "UPDATE mcp_tokens SET client=? WHERE id=?", client, p.tokenID)
				return err
			})
			if err != nil {
				plugin.Internal(w, err)
				return
			}
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authKey{}, p)))
	})
}

// requestBody reads an MCP request. Only an upload call may exceed the usual 256 KiB, up to the
// base64 of a 20 MB file.
func requestBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	const usual = 256 << 10
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, int64(base64.StdEncoding.EncodedLen(maxBase64Upload))+usual))
	if err != nil {
		plugin.Problem(w, http.StatusRequestEntityTooLarge, "MCP request is too large")
		return nil, false
	}
	if len(body) > usual {
		var call struct {
			Method string
			Params struct{ Name string }
		}
		if json.Unmarshal(body, &call) != nil || call.Method != "tools/call" || call.Params.Name != "upload" {
			plugin.Problem(w, http.StatusRequestEntityTooLarge, "Only upload takes more than 256 KiB")
			return nil, false
		}
	}
	return body, true
}

// clientName reads the client's name from an initialise request. The server is stateless, so a
// later tool call learns it from the token.
func clientName(body []byte) (string, bool) {
	var call struct {
		Method string
		Params struct {
			ClientInfo struct {
				Name  string
				Title string
			} `json:"clientInfo"`
		}
	}
	if json.Unmarshal(body, &call) != nil || call.Method != "initialize" {
		return "", false
	}
	name := strings.TrimSpace(cmp.Or(call.Params.ClientInfo.Title, call.Params.ClientInfo.Name))
	if len(name) > 80 || strings.ContainsFunc(name, unicode.IsControl) {
		return "", true
	}
	return name, true
}
