// Package shares gives a gallery item, a chat or a run's results public links to a page that shows them.
package shares

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"html/template"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Plugin is Shares, on unless studio.yaml turns it off.
type Plugin struct{}

func (Plugin) Description() string {
	return "Gives gallery items and chats public links."
}

func (Plugin) On() bool { return true }

type settings struct {
	SigningKeyEnv string `yaml:"signing-key-env" doc:"Environment variable holding a 32-byte key to sign share links." example:"STUDIO_SHARES_SIGNING_KEY"`
}

func (Plugin) Settings() any { return &settings{} }

type service struct {
	plugin.Services
	// key signs share links so they can be listed again; without it each link is shown once.
	key      []byte
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wg.Wait()
}

const notFound = "Item not found"

//go:embed migrations/*.sql
var schema embed.FS

func (Plugin) Configure(services plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	s := &service{Services: services}
	if cfg.SigningKeyEnv != "" {
		key, err := plugin.Env("signing-key-env", cfg.SigningKeyEnv)
		if err != nil {
			return plugin.Contribution{}, err
		}
		if len(key) < 32 {
			return plugin.Contribution{}, errors.New(cfg.SigningKeyEnv + ": expected at least 32 bytes")
		}
		s.key = []byte(key)
	}
	files, _ := fs.Sub(schema, "migrations")
	tool := plugin.Tool{Title: "Share", Mutates: true, MCPOnly: true, Call: s.shareTool, InputSchema: plugin.Schema(`
"id":{"type":"integer","description":"The gallery item."}`, `"id"`),
		Description: "Make a public link anyone can open to an item. Only when the user asks."}
	links := plugin.Tool{Title: "Shared Links", Mutates: true, Asks: asksRevoke, Call: s.linksTool, InputSchema: plugin.Schema(`
"action":{"enum":["list","revoke","revoke_all"],"description":"list the user's public links, revoke one, or revoke_all of them."},
"link":{"type":"string","description":"revoke: the link's ID, from list."}`, `"action"`),
		Description: "List the public links the user has shared, with what each opens and when it ends, or revoke one or all of them, which stops them working at once and can't be undone. Revoke only when the user asks."}
	routes := []plugin.Route{
		{Method: "GET", Path: "/links", Handler: plugin.Handle(s.links)},
		{Method: "DELETE", Path: "/links", Handler: plugin.Handle(s.revokeAllLinks)},
		{Method: "DELETE", Path: "/links/{link}", Handler: plugin.Handle(s.revokeLink)},
		{Method: "GET", Path: "/media/{id}", Handler: plugin.Handle(s.list)},
		{Method: "POST", Path: "/media/{id}", Handler: plugin.HandleStatus(http.StatusCreated, s.create)},
		{Method: "DELETE", Path: "/media/{id}/{share}", Handler: plugin.Handle(s.revoke)},
	}
	mounts := []plugin.Mount{
		{Pattern: "GET /share/{token}", Handler: plugin.Public[sharedToken, string]("html", s.page)},
		{Pattern: "GET /api/shares/{token}/{part}", Handler: plugin.Public[sharedPart, plugin.File]("binary", s.public)},
		{Pattern: "GET /api/shares/{token}/{part}/{media}", Handler: plugin.Public[sharedMedia, plugin.File]("binary", s.runFile)},
	}
	var observe map[string]func(int64, any)
	if s.Enabled("chat") {
		tool.InputSchema = plugin.Schema(`
"id":{"type":"integer","description":"The gallery item."},
"chat":{"type":"string","description":"In place of id, a chat: the end of its address in Studio."}`, ``)
		tool.Description = "Make a public link anyone can open to an item or a chat. A chat's page shows its title, " +
			"its messages so far and their pictures and videos; sharing it again adds what was said and made since to the same link. Only when the user asks."
		observe = map[string]func(int64, any){plugin.ChatDeleted.Name(): s.chatDeleted}
		routes = append([]plugin.Route{
			{Method: "GET", Path: "/chats", Handler: plugin.Handle(s.chats)},
			{Method: "POST", Path: "/chats/{chat}", Handler: plugin.HandleStatus(http.StatusCreated, s.shareChat)},
			{Method: "DELETE", Path: "/chats/{chat}", Handler: plugin.Handle(s.revokeChat)},
		}, routes...)
		mounts = append(mounts, plugin.Mount{Pattern: "GET /api/shares/{token}/chat", Handler: plugin.Public[sharedToken, sharedChat]("json", s.publicChat)})
	}
	return plugin.Contribution{
		Migrations: files,
		Offers:     domains.Offers{Shares: offered{s}},
		Observe:    observe,
		Tasks:      []func(context.Context){s.shutdown},
		Tools:      map[string]plugin.Tool{"share": tool, "shared_links": links},
		Routes:     routes,
		Mounts:     mounts,
	}, nil
}

type share struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	// salt, with the share key, rebuilds the link's token; older and unsigned links have none.
	salt string
	// hash is the stored hash of the token the link opens with.
	hash string
}

type listed struct {
	share
	URL string `json:"url,omitempty"`
}

// itemRef is the gallery item a route's links open.
type itemRef struct {
	ID int64 `json:"-" path:"id" label:"media"`
}

type linkRef struct {
	itemRef
	Share string `json:"-" path:"share"`
}

type newLink struct {
	share
	URL string `json:"url"`
}

// linkChange is an item's link made or revoked.
type linkChange struct {
	ID      string `json:"id"`
	MediaID int64  `json:"mediaId"`
}

var (
	linkCreated = events.Of[linkChange]("shares.created")
	linkRevoked = events.Of[linkChange]("shares.revoked")
	// linksRevoked is every link of the account's revoked at once.
	linksRevoked = events.Of[struct{}]("shares.revoked.all")
)

func (s *service) list(ctx context.Context, a accounts.Account, in itemRef) ([]listed, error) {
	var links []listed
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var owned bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM media WHERE id=? AND account_id=?)`, in.ID, a.ID).Scan(&owned); err != nil || !owned {
			return cmp.Or(err, sql.ErrNoRows)
		}
		rows, err := tx.QueryContext(ctx, `SELECT id,created_at,salt,token_hash FROM media_shares WHERE media_id=? ORDER BY created_at DESC,id`, in.ID)
		if err != nil {
			return err
		}
		links, err = database.Collect(rows, func(rows *sql.Rows) (listed, error) {
			var link listed
			err := rows.Scan(&link.ID, &link.CreatedAt, &link.salt, &link.hash)
			link.URL = s.signed(link.share)
			return link, err
		})
		return err
	})
	return links, plugin.Missing(err, notFound)
}

func (s *service) create(ctx context.Context, a accounts.Account, in itemRef) (newLink, error) {
	link := share{ID: rand.Text(), CreatedAt: time.Now().UnixMilli()}
	token := rand.Text() + rand.Text()
	if s.key != nil {
		link.salt = rand.Text()
		token = s.token(link)
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media_shares(id,token_hash,media_id,created_at,salt) SELECT ?,?,?,?,?
			WHERE EXISTS (SELECT 1 FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL AND hidden=0 AND EXISTS
			(SELECT 1 FROM accounts WHERE id=media.account_id AND disabled=0 AND deleted=0)) RETURNING id`,
			link.ID, accounts.TokenHash(token), in.ID, link.CreatedAt, link.salt, a.ID, in.ID).Scan(&link.ID)
	})
	if err != nil {
		return newLink{}, plugin.Missing(err, notFound)
	}
	linkCreated.Publish(s.Publish, a.ID, linkChange{link.ID, in.ID})
	return newLink{link, s.url(token)}, nil
}

func (s *service) revoke(ctx context.Context, a accounts.Account, in linkRef) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `DELETE FROM media_shares WHERE id=? AND
			media_id=(SELECT id FROM media WHERE id=? AND account_id=?) RETURNING id`, in.Share, in.ID, a.ID).Scan(&in.Share)
	})
	if err == nil {
		linkRevoked.Publish(s.Publish, a.ID, linkChange{in.Share, in.ID})
	}
	return plugin.None{}, plugin.Missing(err, notFound)
}

// unsignedNote says why sharing a chat again answers without its link.
const unsignedNote = "The chat's link now shows its latest messages, but Studio can't show its address again: " +
	"without the signing key it was made with, a link shows only once. For a new address, revoke this link's id with shared_links, then share the chat again."

func (s *service) shareTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID   int64  `json:"id"`
		Chat string `json:"chat"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Chat != "" {
		link, err := s.shareChat(ctx, a, chatRef{args.Chat})
		if err != nil || link.URL != "" {
			return link, err
		}
		return struct {
			chatLink
			Note string `json:"note"`
		}{link, unsignedNote}, nil
	}
	return s.create(ctx, a, itemRef{args.ID})
}

// token derives a signed link's token, so only its hash and salt are stored.
func (s *service) token(link share) string {
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte(link.ID + "\x00" + link.salt))
	return hex.EncodeToString(mac.Sum(nil))
}

// signed is a signed link's address, empty for one Studio can't sign again, as after its key changes.
func (s *service) signed(link share) string {
	if s.key == nil || link.salt == "" {
		return ""
	}
	token := s.token(link)
	if accounts.TokenHash(token) != link.hash {
		return ""
	}
	return s.url(token)
}

func (s *service) url(token string) string {
	return strings.TrimRight(s.PublicURL, "/") + "/share/" + token
}

// sharedToken, sharedPart and sharedMedia are what the public routes take.
type sharedToken struct {
	Token string `json:"-" path:"token"`
}

type sharedPart struct {
	sharedToken
	Part  string `json:"-" path:"part"`
	Range string `json:"-" header:"Range"`
}

type sharedMedia struct {
	sharedPart
	Media string `json:"-" path:"media"`
}

// shared reads the item a link shows, while it and its owner's account are available.
func (s *service) shared(r *http.Request, token string) (items.Media, error) {
	var account, id int64
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(r.Context(), `SELECT account_id,id FROM media WHERE deleted_at IS NULL AND hidden=0
			AND id=(SELECT media_id FROM media_shares WHERE token_hash=?)
			AND EXISTS (SELECT 1 FROM accounts WHERE id=media.account_id AND disabled=0 AND deleted=0)`, accounts.TokenHash(token)).Scan(&account, &id)
	})
	if err != nil {
		return items.Media{}, err
	}
	return s.Store.Items.Media(r.Context(), account, id)
}

// title is what a shared item is called, which an untitled one lacks.
func title(item items.Media) string { return cmp.Or(item.Title, "Shared Media") }

// unlisted keeps a shared page and its files out of search engines, and its link out of what they open.
func unlisted(w http.ResponseWriter) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
}

func (s *service) public(w http.ResponseWriter, r *http.Request) {
	unlisted(w)
	token := r.PathValue("token")
	item, err := s.shared(r, token)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	switch r.PathValue("part") {
	case "file", "thumb":
		s.serve(w, r, item, r.PathValue("part") == "thumb")
	default:
		plugin.Problem(w, http.StatusNotFound, "Share route not found")
	}
}

// serve writes a shared item's file, without the metadata it holds, or its thumbnail.
func (s *service) serve(w http.ResponseWriter, r *http.Request, item items.Media, thumb bool) {
	var file io.ReadSeekCloser
	var err error
	name, mime := filepath.Base(item.Path)+".webp", "image/webp"
	if thumb {
		file, err = s.Media.Open(item, true)
	} else {
		name = filepath.Base(item.Path) + ".clean"
		file, mime, err = s.Media.Clean(r.Context(), item)
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, media.ErrNoClean) {
		plugin.Problem(w, http.StatusNotFound, "Media file not found")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	defer file.Close()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", mime)
	w.Header().Set("ETag", `"`+name+`"`)
	http.ServeContent(w, r, name, time.Time{}, file)
}

var page = template.Must(template.New("share").Parse(`<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} · Studio</title>
<meta property="og:title" content="{{.Title}}">
<meta property="og:image" content="{{.PosterURL}}">
<meta name="referrer" content="no-referrer">
</head>
<body><main><h1>{{.Title}}</h1>
{{if eq .Kind "video"}}<video controls playsinline poster="{{.Poster}}" src="{{.File}}" style="max-width:100%"></video>
{{else if eq .Kind "audio"}}<audio controls src="{{.File}}"></audio>
{{else}}<img src="{{.File}}" alt="{{.Title}}" style="max-width:100%">{{end}}
</main></body></html>`))

func (s *service) page(w http.ResponseWriter, r *http.Request) {
	unlisted(w)
	token := r.PathValue("token")
	item, err := s.shared(r, token)
	if errors.Is(err, sql.ErrNoRows) {
		s.showRun(w, r, token)
		return
	}
	if !plugin.Respond(w, err, notFound) {
		return
	}
	base := "/api/shares/" + token
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	_ = page.Execute(w, struct {
		Title, Poster, PosterURL, File, Kind string
	}{title(item), base + "/thumb", strings.TrimRight(s.PublicURL, "/") + base + "/thumb", base + "/file", item.Kind})
}
