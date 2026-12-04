package mcp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type token struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	CreatedAt int64  `json:"createdAt"`
}

type principal struct {
	account store.Account
	tokenID string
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
			rows, err := tx.QueryContext(ctx, "SELECT id,label,created_at FROM mcp_tokens WHERE account_id=? ORDER BY created_at DESC,id", a.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var t token
				if err := rows.Scan(&t.ID, &t.Label, &t.CreatedAt); err != nil {
					return err
				}
				list = append(list, t)
			}
			return rows.Err()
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
		if args.Label == "" || len(args.Label) > 100 {
			plugin.Problem(w, 400, "Provide a token name")
			return
		}
		t := token{rand.Text(), args.Label, time.Now().UnixMilli()}
		secret := "studio_mcp_" + rand.Text() + rand.Text()
		err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO mcp_tokens VALUES(?,?,?,?,?)", t.ID, a.ID, t.Label, digest(secret), t.CreatedAt)
			return err
		})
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

func (s *service) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if origin := r.Header.Get("Origin"); origin != "" && origin != strings.TrimRight(s.PublicURL, "/") {
			plugin.Problem(w, 403, "Invalid MCP origin")
			return
		}
		var p principal
		var id int64
		header := strings.Fields(r.Header.Get("Authorization"))
		if len(header) != 2 || !strings.EqualFold(header[0], "Bearer") || !strings.HasPrefix(header[1], "studio_mcp_") {
			w.Header().Set("WWW-Authenticate", "Bearer")
			plugin.Problem(w, 401, "Studio MCP bearer token required")
			return
		}
		err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(r.Context(), "SELECT id,account_id FROM mcp_tokens WHERE token_hash=?", digest(header[1])).Scan(&p.tokenID, &id)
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
		r.Body = http.MaxBytesReader(w, r.Body, 256<<10)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authKey{}, p)))
	})
}
