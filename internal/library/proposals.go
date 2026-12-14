package library

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type proposal struct {
	ID        string `json:"id"`
	Owner     int64  `json:"accountId"`
	Entry     Entry  `json:"entry"`
	Status    string `json:"status"`
	Version   int64  `json:"version"`
	CreatedAt int64  `json:"createdAt"`
}

func scanProposal(row interface{ Scan(...any) error }) (proposal, error) {
	var p proposal
	var data string
	err := row.Scan(&p.ID, &p.Owner, &data, &p.Status, &p.Version, &p.CreatedAt)
	if err == nil {
		err = json.Unmarshal([]byte(data), &p.Entry)
	}
	return p, err
}

func (l library) proposals(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		status := r.URL.Query().Get("status")
		if status != "" && status != "pending" && status != "accepted" && status != "declined" {
			plugin.Problem(w, 400, "Invalid proposal status")
			return
		}
		result := []proposal{}
		err := l.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT id,owner_id,entry,status,version,created_at
				FROM library_proposals WHERE (owner_id=? OR ?) AND
				(? OR uncensored=0) AND (?='' OR status=?)
				ORDER BY created_at DESC,id DESC LIMIT 100`, a.ID, a.Role == store.Administrator, a.Access.Features["uncensoredModels"], status, status)
			if err != nil {
				return err
			}
			result, err = store.Collect(rows, func(rows *sql.Rows) (proposal, error) { return scanProposal(rows) })
			return err
		})
		if plugin.Respond(w, err, notFound) {
			plugin.JSON(w, 200, result)
		}
		return
	}
	var e Entry
	if !plugin.Decode(w, r, &e) {
		return
	}
	l.submitProposal(w, r, a, e)
}

func (l library) submitProposal(w http.ResponseWriter, r *http.Request, a store.Account, e Entry) {
	ctx := r.Context()
	owner, ok := scope(e.Kind, a)
	if !ok || owner != 0 || (e.Uncensored && !a.Access.Features["uncensoredModels"]) {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	if e.ID == "" && e.Kind != modelKind {
		e.ID = rand.Text()
	}
	if e.Kind == modelKind && !plugin.Respond(w, l.Store.CheckModel(ctx, a, e.ID), notFound) {
		return
	}
	if !plugin.Respond(w, validate(ctx, l.Store, &e), notFound) {
		return
	}
	p := proposal{ID: rand.Text(), Owner: a.ID, Entry: e, Status: "pending", Version: 1, CreatedAt: time.Now().UnixMilli()}
	data, err := json.Marshal(e)
	if !plugin.Respond(w, err, notFound) {
		return
	}
	err = l.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO library_proposals VALUES (?,?,?,?,?,?)", p.ID, p.Owner, string(data), p.Status, p.Version, p.CreatedAt)
		return err
	})
	if plugin.Respond(w, err, notFound) {
		l.proposalChanged(ctx, p)
		plugin.JSON(w, 201, p)
	}
}

func (l library) decide(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	var form struct {
		Decision string
		Version  int64
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	status := "declined"
	if form.Decision == "accept" {
		status = "accepted"
	} else if form.Decision != "decline" {
		plugin.Problem(w, 400, "Choose accept or decline")
		return
	}
	ctx := r.Context()
	var p proposal
	var applied Entry
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, `UPDATE library_proposals SET status=?,version=version+1
			WHERE id=? AND status='pending' AND version=? AND (? OR uncensored=0)
			RETURNING id,owner_id,entry,status,version,created_at`,
			status, r.PathValue("id"), form.Version, a.Access.Features["uncensoredModels"]))
		if errors.Is(err, sql.ErrNoRows) {
			return errConflict
		}
		if err != nil {
			return err
		}
		if status == "accepted" {
			applied, err = save(ctx, tx, p.Entry, a.ID)
		}
		return err
	})
	if plugin.Respond(w, err, notFound) {
		l.proposalChanged(ctx, p)
		if status == "accepted" {
			l.changed(ctx, "item.saved", applied)
		}
		plugin.JSON(w, 200, p)
	}
}

func (l library) proposalChanged(ctx context.Context, p proposal) {
	if ids, err := l.Store.AccessRecipients(ctx, p.Owner, ""); err == nil {
		for _, id := range ids {
			l.Publish(id, "proposal.changed", map[string]any{"id": p.ID, "status": p.Status, "version": p.Version})
		}
	}
}
