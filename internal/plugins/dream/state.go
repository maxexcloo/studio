package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type accountState struct {
	Paused   bool   `json:"paused"`
	Format   string `json:"format"`
	Kind     string `json:"kind"`
	Provider string `json:"provider"`
	Status   string `json:"status"`
	Error    string `json:"error,omitempty"`
	Version  int64  `json:"-"`
}

func (s *service) initial() accountState {
	kind, provider := "image", "radiance"
	if len(s.ImageModels) == 0 {
		kind = "video"
	}
	if len(s.ImageModels)+len(s.VideoModels) == 0 {
		provider, kind = "cloud", "image"
		if len(s.CloudImageModels) == 0 {
			kind = "video"
		}
	}
	return accountState{Paused: true, Format: "single", Kind: kind, Provider: provider, Status: "paused"}
}

func (s *service) readState(ctx context.Context, tx *sql.Tx, account int64) (accountState, error) {
	var a accountState
	err := tx.QueryRowContext(ctx, `SELECT paused,format,kind,provider,status,error,version FROM dream_accounts WHERE account_id=?`, account).
		Scan(&a.Paused, &a.Format, &a.Kind, &a.Provider, &a.Status, &a.Error, &a.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return s.initial(), nil
	}
	return a, err
}

func (s *service) state(w http.ResponseWriter, r *http.Request, a store.Account) {
	var state accountState
	var images, videos quota
	var counts deckCounts
	var allocated allocation
	var lastVisit *int64
	now := time.Now()
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		ctx := r.Context()
		var err error
		state, err = s.readState(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		images, err = s.allowance(ctx, tx, a.ID, "image", now)
		if err != nil {
			return err
		}
		videos, err = s.allowance(ctx, tx, a.ID, "video", now)
		if err != nil {
			return err
		}
		if counts, err = s.deck(ctx, tx, a.ID); err != nil {
			return err
		}
		if allocated, err = readAllocation(ctx, tx, a.ID); err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, "SELECT (SELECT visited_at FROM dream_visits WHERE account_id=?)", a.ID).Scan(&lastVisit)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, 200, map[string]any{"settings": state, "ready": counts.Image.Ready + counts.Video.Ready, "pending": counts.Image.Pending + counts.Video.Pending, "counts": counts, "allocation": allocated, "lastVisit": lastVisit, "image": images, "video": videos,
			"resetsAt": now.UTC().Truncate(24 * time.Hour).Add(24 * time.Hour)})
	}
}

func (s *service) configure(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Format   string `json:"format"`
		Kind     string `json:"kind"`
		Provider string `json:"provider,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Provider == "" {
		input.Provider = "radiance"
	}
	if (input.Provider != "radiance" && input.Provider != "cloud") ||
		(input.Provider == "cloud" && !a.Access.Features["cloudModels"]) || (input.Format != "single" && input.Format != "pair" && input.Format != "set") || len(s.models(input.Kind, input.Provider)) == 0 {
		plugin.Problem(w, 400, "Choose single, pair or set and a configured media kind")
		return
	}
	s.change(w, r, a.ID, func(state *accountState) {
		state.Kind, state.Format, state.Provider = input.Kind, input.Format, input.Provider
	})
}

func (s *service) pause(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.change(w, r, a.ID, func(state *accountState) { state.Paused = strings.HasSuffix(r.URL.Path, "/pause") })
}

func (s *service) change(w http.ResponseWriter, r *http.Request, id int64, edit func(*accountState)) {
	ctx := r.Context()
	var state accountState
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		state, err = s.readState(ctx, tx, id)
		if err != nil {
			return err
		}
		edit(&state)
		state.Status, state.Error = "learning", ""
		if state.Paused {
			state.Status = "paused"
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,format,kind,provider,status) VALUES (?,?,?,?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused,format=excluded.format,kind=excluded.kind,provider=excluded.provider,
			status=excluded.status,error='',version=version+1`, id, state.Paused, state.Format, state.Kind, state.Provider, state.Status)
		return err
	})
	if replyError(w, err) {
		s.Publish(id, "state", state)
		s.signal(id)
		plugin.JSON(w, 200, state)
	}
}

func (s *service) raise(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Invalid account ID")
		return
	}
	var input struct {
		Kind       string
		Additional int
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if len(s.models(input.Kind, "radiance"))+len(s.models(input.Kind, "cloud")) == 0 || input.Additional <= 0 || input.Additional > 1000 {
		plugin.Problem(w, 400, "Choose a configured kind and raise today’s limit by 1 to 1,000")
		return
	}
	ctx := r.Context()
	if _, err = s.Store.EnabledAccount(ctx, id); !replyError(w, err) {
		return
	}
	now := time.Now()
	var q quota
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_quota VALUES (?,?,?,?)
			ON CONFLICT(account_id,day,kind) DO UPDATE SET extra=extra+excluded.extra`,
			id, now.UTC().Format(time.DateOnly), input.Kind, input.Additional)
		if err != nil {
			return err
		}
		q, err = s.allowance(ctx, tx, id, input.Kind, now)
		return err
	})
	if replyError(w, err) {
		s.Publish(id, "quota", map[string]any{"kind": input.Kind, "quota": q})
		s.signal(id)
		plugin.JSON(w, 200, q)
	}
}
