// Package posts puts a person's own pictures and clips on their Civitai account, several as one post, and
// keeps which items went where, so each says it was posted and links back.
//
//   - posts.go: what Studio keeps of a post.
//   - start.go: what is said and refused before anything leaves Studio.
//   - send.go: uploading the files, without their metadata, and making the draft.
//   - change.go: looking at a post again, publishing it and deleting its draft.
//   - key.go: what the connected key may do.
//   - tool.go: the tool for Chat and MCP clients.
//
// The owner's decisions: a post is always made as a draft, and publishing is asked for separately. The prompt
// and settings go only if the person leaves that on. Hidden items, and those made from someone's references,
// are said first. Nothing is ever sent twice to make up for an answer that didn't come: Studio looks for the
// draft on Civitai, and says so when it can't tell.
package posts

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Service posts to Civitai.
type Service struct {
	plugin.Services
	site *site.Service
	// goTask runs work that outlives its request, which the plugin waits for as Studio stops.
	goTask func(func())
	// pause is how long it waits between looks for a draft whose answer didn't come.
	pause time.Duration
}

func New(deps plugin.Services, site *site.Service, goTask func(func())) *Service {
	return &Service{Services: deps, site: site, goTask: goTask, pause: 3 * time.Second}
}

var postsChanged = events.Of[struct{}]("civitai.posts.changed")

// State is where a post stands.
type State string

const (
	sending   State = "sending"
	draft     State = "draft"
	published State = "published"
	// failed left nothing on Civitai.
	failed State = "failed"
	// unsure may have left a draft: Civitai was asked for it and didn't answer.
	unsure State = "unsure"
)

func (State) TypeScript() string { return `"sending" | "draft" | "published" | "failed" | "unsure"` }

// Post is a post made from Studio.
type Post struct {
	ID    int64   `json:"id"`
	Media []int64 `json:"media"`
	Title string  `json:"title,omitempty"`
	State State   `json:"state"`
	// Problem says why it failed, or what Studio doesn't know.
	Problem string `json:"problem,omitempty"`
	// URL is its page on Civitai, a draft's being where it is edited.
	URL       string `json:"url,omitempty"`
	CreatedAt int64  `json:"createdAt"`

	civitai  int64
	username string
	uploads  []string
}

type postList struct {
	Items []Post `json:"items"`
}

type postRef struct {
	ID int64 `json:"-" path:"id" label:"post"`
}

const columns = "SELECT id,civitai_id,username,media,uploads,title,state,problem,created_at FROM civitai_posts"

func scan(row database.Scanner) (Post, error) {
	var p Post
	var media, uploads []byte
	if err := row.Scan(&p.ID, &p.civitai, &p.username, &media, &uploads, &p.Title, &p.State, &p.Problem, &p.CreatedAt); err != nil {
		return p, err
	}
	if p.civitai > 0 {
		p.URL = "https://civitai.com/posts/" + strconv.FormatInt(p.civitai, 10)
		if p.State == draft {
			p.URL += "/edit"
		}
	}
	if err := json.Unmarshal(media, &p.Media); err != nil {
		return p, err
	}
	return p, json.Unmarshal(uploads, &p.uploads)
}

func all(ctx context.Context, tx *sql.Tx, account int64) ([]Post, error) {
	rows, err := tx.QueryContext(ctx, columns+" WHERE account_id=? ORDER BY id DESC", account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Post, error) { return scan(rows) })
}

// List is the account's posts, newest first.
func (s *Service) List(ctx context.Context, a accounts.Account, _ plugin.None) (postList, error) {
	var list postList
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		list.Items, err = all(ctx, tx, a.ID)
		return err
	})
	return list, err
}

func (s *Service) post(ctx context.Context, account, id int64) (Post, error) {
	var p Post
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = scan(tx.QueryRowContext(ctx, columns+" WHERE account_id=? AND id=?", account, id))
		return err
	})
	return p, plugin.Missing(err, "That post isn't in Studio")
}

// keep records where a post stands, whether or not who asked is still there.
func (s *Service) keep(ctx context.Context, account int64, p Post) (Post, error) {
	ctx = context.WithoutCancel(ctx)
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		p, err = scan(tx.QueryRowContext(ctx, `UPDATE civitai_posts SET civitai_id=?,uploads=?,state=?,problem=? WHERE account_id=? AND id=?
			RETURNING id,civitai_id,username,media,uploads,title,state,problem,created_at`, p.civitai, listed(p.uploads), p.State, p.Problem, account, p.ID))
		return err
	})
	if err != nil {
		return p, plugin.Missing(err, "That post isn't in Studio")
	}
	postsChanged.Publish(s.Publish, account, struct{}{})
	return p, nil
}

// forget drops what Studio keeps of a post, which changes nothing on Civitai.
func (s *Service) forget(ctx context.Context, account, id int64) error {
	ctx = context.WithoutCancel(ctx)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_posts WHERE account_id=? AND id=?", account, id)
		return err
	}); err != nil {
		return err
	}
	postsChanged.Publish(s.Publish, account, struct{}{})
	return nil
}

func listed(uploads []string) string {
	if uploads == nil {
		return "[]"
	}
	raw, _ := json.Marshal(uploads)
	return string(raw)
}

// Recover settles the posts Studio was sending when it last stopped: one it hadn't asked Civitai for failed,
// and one it had is unsure.
func (s *Service) Recover(ctx context.Context) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE civitai_posts SET state=CASE uploads WHEN '[]' THEN 'failed' ELSE 'unsure' END,
			problem=CASE uploads WHEN '[]' THEN ? ELSE ? END WHERE state='sending'`, stoppedProblem, unsureProblem)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err == nil && n > 0 {
			slog.Info("Studio stopped while posting to Civitai", "posts", n)
		}
		return nil
	})
}
