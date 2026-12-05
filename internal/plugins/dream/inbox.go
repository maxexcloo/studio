package dream

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type proposal struct {
	ID         int64        `json:"id"`
	ProjectID  *int64       `json:"projectId,omitempty"`
	Draft      projectInput `json:"draft"`
	Status     string       `json:"status"`
	CreatedAt  int64        `json:"createdAt"`
	AppliedID  *int64       `json:"appliedId,omitempty"`
	appliedRev *int64
}

const proposalFields = "id,project_id,body,status,created_at,applied_id,applied_version"

func scanProposal(row interface{ Scan(...any) error }) (proposal, error) {
	var p proposal
	var body []byte
	err := row.Scan(&p.ID, &p.ProjectID, &body, &p.Status, &p.CreatedAt, &p.AppliedID, &p.appliedRev)
	if err == nil {
		err = json.Unmarshal(body, &p.Draft)
	}
	return p, err
}

func (s *service) inbox(w http.ResponseWriter, r *http.Request, a store.Account) {
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "pending"
	}
	if status != "pending" && status != "accepted" && status != "dismissed" {
		plugin.Problem(w, http.StatusBadRequest, "Invalid proposal status")
		return
	}
	ctx := r.Context()
	list := []proposal{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+proposalFields+` FROM dream_proposals
			WHERE account_id=? AND status=? ORDER BY id DESC LIMIT 100`, a.ID, status)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanProposal(rows)
			if err != nil {
				return err
			}
			list = append(list, p)
		}
		return rows.Err()
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"proposals": list})
	}
}

func (s *service) proposeProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		ProjectID *int64       `json:"projectId,omitempty"`
		Draft     projectInput `json:"draft"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !input.Draft.valid() || (input.ProjectID != nil && (*input.ProjectID <= 0 || input.Draft.Version <= 0)) {
		plugin.Problem(w, http.StatusBadRequest, "Provide a project name, brief and current version for proposed edits")
		return
	}
	ctx := r.Context()
	body, err := json.Marshal(input.Draft)
	if !replyError(w, err) {
		return
	}
	var p proposal
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if input.ProjectID != nil {
			current, err := getProject(ctx, tx, a.ID, *input.ProjectID)
			if err != nil {
				return err
			}
			if current.Archived || current.Version != input.Draft.Version {
				return errConflict
			}
		}
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, `INSERT INTO dream_proposals(account_id,project_id,body,created_at)
			VALUES (?,?,?,?) RETURNING `+proposalFields, a.ID, input.ProjectID, string(body), time.Now().UnixMilli()))
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", p)
		plugin.JSON(w, http.StatusCreated, p)
	}
}

func (s *service) decideProposal(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	var input struct {
		Action string `json:"action"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Action != "accept" && input.Action != "dismiss" {
		plugin.Problem(w, http.StatusBadRequest, "Choose accept or dismiss")
		return
	}
	ctx := r.Context()
	var p proposal
	var applied *project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, "SELECT "+proposalFields+" FROM dream_proposals WHERE account_id=? AND id=?", a.ID, id))
		if err != nil {
			return err
		}
		if p.Status != "pending" {
			return errConflict
		}
		p.Status = "dismissed"
		if input.Action == "accept" {
			var projectID int64
			if p.ProjectID != nil {
				projectID = *p.ProjectID
			}
			stored, err := writeProject(ctx, tx, a.ID, projectID, p.Draft)
			if err != nil {
				return err
			}
			p.Status, p.AppliedID, p.appliedRev = "accepted", &stored.ID, &stored.Version
			applied = &stored
		}
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status=?,applied_id=?,applied_version=?
			WHERE id=?`, p.Status, p.AppliedID, p.appliedRev, id)
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", p)
		if applied != nil {
			s.Publish(a.ID, "project", map[string]any{"project": applied, "action": "saved"})
			s.signal(a.ID)
		}
		plugin.JSON(w, http.StatusOK, p)
	}
}

func (s *service) undoProposal(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var p proposal
	var reverted *project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, "SELECT "+proposalFields+" FROM dream_proposals WHERE account_id=? AND id=?", a.ID, id))
		if err != nil {
			return err
		}
		if p.Status == "pending" {
			return errConflict
		}
		if p.Status == "accepted" {
			if p.AppliedID == nil || p.appliedRev == nil {
				return errConflict
			}
			current, err := getProject(ctx, tx, a.ID, *p.AppliedID)
			if err != nil {
				return err
			}
			if current.Archived || current.Version != *p.appliedRev {
				return errConflict
			}
			if p.ProjectID == nil {
				if err := archiveProject(ctx, tx, a.ID, current.ID); err != nil {
					return err
				}
				current, err = getProject(ctx, tx, a.ID, current.ID)
			} else {
				current, err = revertProject(ctx, tx, a.ID, current.ID)
			}
			if err != nil {
				return err
			}
			reverted = &current
		}
		p.Status, p.AppliedID, p.appliedRev = "pending", nil, nil
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status='pending',applied_id=NULL,applied_version=NULL
			WHERE id=?`, id)
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", p)
		if reverted != nil {
			s.Publish(a.ID, "project", map[string]any{"project": reverted, "action": "restored"})
			s.signal(a.ID)
		}
		plugin.JSON(w, http.StatusOK, p)
	}
}
