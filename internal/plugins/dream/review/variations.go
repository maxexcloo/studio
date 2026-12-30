package review

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// More keeps a single card's result (or names a kept member of a decided card) and steers the
// next new image ideas toward it.
func (s *Service) More(ctx context.Context, a accounts.Account, in wire.MemberForm) (plugin.None, error) {
	var outcome *Decision
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		if c.Source == "character" {
			return errVerdict
		}
		if c.Status == "ready" {
			if c.Members != 1 {
				return errVerdict
			}
			kept, err := s.Decide(ctx, tx, a.ID, in.ID, wire.Feedback{Action: "keep"})
			if err != nil {
				return err
			}
			if len(kept.kept) == 0 {
				return core.ErrConflict
			}
			outcome = &kept
			in.MediaID = kept.kept[0]
		}
		var chosen string
		if err := tx.QueryRowContext(ctx, `SELECT choice FROM dream_members WHERE card_id=? AND media_id=?`, in.ID, in.MediaID).Scan(&chosen); err != nil {
			return err
		}
		if chosen != "keep" && chosen != "like" {
			return errVerdict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_steers VALUES (?,?,?,?) ON CONFLICT(account_id)
			DO UPDATE SET card_id=excluded.card_id,media_id=excluded.media_id,remaining=excluded.remaining`, a.ID, in.ID, in.MediaID, steerCount)
		return err
	})
	if errors.Is(err, errVerdict) {
		return plugin.None{}, plugin.Refuse(http.StatusConflict, "Choose a kept result, or rate the whole card first")
	}
	if err != nil {
		return plugin.None{}, err
	}
	if outcome != nil {
		s.Decided(a.ID, in.ID, "keep", *outcome)
	} else {
		s.Signal(a.ID)
	}
	return plugin.None{}, nil
}

// steerCount is how many new image ideas More Like This steers.
const steerCount = 2

// Variations keeps a result and queues new seeds of it as the account's own job, which joins the
// gallery as it finishes.
func (s *Service) Variations(ctx context.Context, a accounts.Account, in wire.VariationsForm) (store.Job, error) {
	if in.Count < 1 || in.Count > 8 {
		return store.Job{}, plugin.ToolError{Message: "Choose 1 to 8 variations"}
	}
	var source store.Job
	var ready bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		ready = c.Status == "ready"
		if c.ProjectID != nil {
			if p, err := projects.GetProject(ctx, tx, a.ID, *c.ProjectID); err == nil && !p.Archived {
				in.Count = requests.CountWithin(in.Count, p.Constraints)
			} else if !errors.Is(err, sql.ErrNoRows) && err != nil {
				return err
			}
		}
		if c.Kind != "image" || (ready && c.Members != 1) || (!ready && c.Status != "decided") {
			return errVerdict
		}
		if ready {
			ids, err := resultIDs(ctx, tx, in.ID, a.ID)
			if err != nil || len(ids) != 1 {
				return errors.Join(err, core.ErrConflict)
			}
			in.MediaID = ids[0]
		}
		var chosen string
		if !ready {
			if err := tx.QueryRowContext(ctx, "SELECT choice FROM dream_members WHERE card_id=? AND media_id=?", in.ID, in.MediaID).Scan(&chosen); err != nil {
				return err
			}
			if chosen != "keep" && chosen != "like" {
				return errVerdict
			}
		}
		var request, references, triggers []byte
		err = tx.QueryRowContext(ctx, `SELECT j.kind,j.provider,j.model,j.request,j.lora_triggers,j.enhance,(SELECT json_group_array(json_object('id',r.media_id,'role',r.role)
			ORDER BY r.position) FROM job_references r WHERE r.job_id=j.id) FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN media m ON m.job_id=j.id WHERE d.card_id=? AND d.active AND m.id=? AND j.account_id=?`, in.ID, in.MediaID, a.ID).
			Scan(&source.Kind, &source.Provider, &source.Model, &request, &triggers, &source.Enhance, &references)
		if err != nil {
			return err
		}
		source.Request = request
		return errors.Join(json.Unmarshal(references, &source.References), json.Unmarshal(triggers, &source.LoRATriggers))
	})
	if errors.Is(err, errVerdict) {
		return store.Job{}, plugin.Refuse(http.StatusConflict, "Variations are for a single image card or a kept image")
	}
	if err != nil {
		return store.Job{}, err
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(source.Request, &params); err != nil {
		return store.Job{}, err
	}
	delete(params, "seed")
	params["n"], _ = json.Marshal(in.Count)
	body, _ := json.Marshal(params)
	job, err := s.Queue.Admit(ctx, a, store.Job{Kind: source.Kind, Provider: source.Provider, Model: source.Model, Request: body,
		References: source.References, LoRATriggers: source.LoRATriggers, Enhance: source.Enhance, ParentID: &in.MediaID, Action: "recreate"})
	if err != nil {
		return store.Job{}, err
	}
	if ready {
		var outcome Decision
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			outcome, err = s.Decide(ctx, tx, a.ID, in.ID, wire.Feedback{Action: "keep"})
			return err
		})
		if err == nil {
			s.Decided(a.ID, in.ID, "keep", outcome)
		} else if !errors.Is(err, core.ErrConflict) {
			return store.Job{}, err
		}
	}
	return job, nil
}
