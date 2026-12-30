package shares

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// runLife is how long a run's link opens its page.
const runLife = 7 * 24 * time.Hour

// offered is what Shares offers the rest of Studio (domains.Shares).
type offered struct{ s *service }

func (o offered) Run(ctx context.Context, account, group int64) (string, error) {
	return o.s.runLink(ctx, account, group)
}

// runLink makes a public link to the page of what a group of the account's jobs has made so far,
// and clears links that have run out.
func (s *service) runLink(ctx context.Context, account, group int64) (string, error) {
	token := rand.Text() + rand.Text()
	now := time.Now()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM shares_runs WHERE created_at<=?`, now.Add(-runLife).UnixMilli()); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO shares_runs(token_hash,account_id,group_id,created_at) VALUES (?,?,?,?)`,
			accounts.TokenHash(token), account, group, now.UnixMilli())
		return err
	})
	if err != nil {
		return "", err
	}
	runChanged.Publish(s.Publish, account, runChange{accounts.TokenHash(token)})
	return s.url(token), nil
}

// run reads the results a run's link shows, oldest first, while the link lasts and their owner's
// account is available, and whether the run still has work to finish. only names one result, or 0 for all.
func (s *service) run(ctx context.Context, token string, only int64) (listed []items.Media, running bool, err error) {
	var account, group int64
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT account_id,group_id FROM shares_runs WHERE token_hash=? AND created_at>?
			AND EXISTS (SELECT 1 FROM accounts WHERE id=shares_runs.account_id AND disabled=0 AND deleted=0)`,
			accounts.TokenHash(token), time.Now().Add(-runLife).UnixMilli()).Scan(&account, &group); err != nil {
			return err
		}
		const jobs = `(SELECT id FROM jobs WHERE account_id=?1 AND coalesce(group_id,id)=?2)`
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE status IN ('queued','running','cancelling') AND id IN `+jobs+`)`,
			account, group).Scan(&running); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id FROM media WHERE account_id=?1 AND deleted_at IS NULL AND hidden=0
			AND (?3=0 OR id=?3) AND job_id IN `+jobs+` ORDER BY id`, account, group, only)
		if err != nil {
			return err
		}
		ids, err := database.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id int64
			return id, rows.Scan(&id)
		})
		if err != nil {
			return err
		}
		byID, err := items.MediaByID(ctx, tx, account, ids)
		for _, id := range ids {
			if m, ok := byID[id]; ok {
				listed = append(listed, m)
			}
		}
		return err
	})
	if err == nil && len(listed) == 0 && (!running || only != 0) {
		err = sql.ErrNoRows
	}
	return listed, running, err
}

var runPage = template.Must(template.New("run").Parse(`<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Results · Studio</title>
<meta name="referrer" content="no-referrer">
{{if .Running}}<meta http-equiv="refresh" content="10">{{end}}
</head>
<body><main><h1>Results</h1>
{{if .Running}}<p>Still Generating</p>{{end}}
{{range .Items}}{{if eq .Kind "video"}}<video controls playsinline preload="metadata" poster="{{.Thumb}}" src="{{.File}}" style="max-width:100%"></video>
{{else if eq .Kind "audio"}}<audio controls preload="metadata" src="{{.File}}"></audio>
{{else}}<a href="{{.File}}"><img src="{{.Thumb}}" alt="" loading="lazy" style="max-width:100%"></a>
{{end}}{{end}}</main></body></html>`))

// showRun writes a run's page, which reloads itself until the run finishes, or a chat's.
func (s *service) showRun(w http.ResponseWriter, r *http.Request, token string) {
	items, running, err := s.run(r.Context(), token, 0)
	if errors.Is(err, sql.ErrNoRows) {
		s.showChat(w, r, token)
		return
	}
	if !plugin.Respond(w, err, notFound) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	type shown struct{ Kind, File, Thumb string }
	list := make([]shown, len(items))
	for i, item := range items {
		id := strconv.FormatInt(item.ID, 10)
		list[i] = shown{item.Kind, fmt.Sprintf("/api/shares/%s/file/%s", token, id), fmt.Sprintf("/api/shares/%s/thumb/%s", token, id)}
	}
	_ = runPage.Execute(w, struct {
		Running bool
		Items   []shown
	}{running, list})
}

// runFile serves one item of a run's page or a chat's, or its thumbnail.
func (s *service) runFile(w http.ResponseWriter, r *http.Request) {
	unlisted(w)
	part := r.PathValue("part")
	id, err := strconv.ParseInt(r.PathValue("media"), 10, 64)
	if err != nil || id <= 0 || part != "file" && part != "thumb" {
		plugin.Problem(w, http.StatusNotFound, "Share route not found")
		return
	}
	listed, _, err := s.run(r.Context(), r.PathValue("token"), id)
	if errors.Is(err, sql.ErrNoRows) {
		listed = make([]items.Media, 1)
		listed[0], err = s.chatItem(r.Context(), r.PathValue("token"), id)
	}
	if !plugin.Respond(w, err, notFound) {
		return
	}
	s.serve(w, r, listed[0], part == "thumb")
}
