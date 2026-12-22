package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// proposal is a change Dream or a chat suggests in the Inbox: a new project (project), a brief
// edit (brief) or a project's pacing (pacing). Draft is the project as accepting would leave it.
type proposal struct {
	ID         int64        `json:"id"`
	Kind       string       `json:"kind"`
	Title      string       `json:"title"`
	Why        string       `json:"why,omitempty"`
	ProjectID  *int64       `json:"projectId,omitempty"`
	Draft      projectInput `json:"draft"`
	Evidence   []int64      `json:"evidence"`
	Status     string       `json:"status"`
	Reason     string       `json:"reason,omitempty"`
	CreatedAt  int64        `json:"createdAt"`
	AppliedID  *int64       `json:"appliedId,omitempty"`
	appliedRev *int64
	key        string
	by         string
}

const (
	proposalFields = "id,kind,title,why,project_id,body,evidence,status,reason,created_at,applied_id,applied_version,key,proposed_by"
	maxReason      = 200
	snooze         = 14 * 24 * time.Hour
)

func scanProposal(row interface{ Scan(...any) error }) (proposal, error) {
	var p proposal
	var body, evidence []byte
	err := row.Scan(&p.ID, &p.Kind, &p.Title, &p.Why, &p.ProjectID, &body, &evidence, &p.Status, &p.Reason, &p.CreatedAt, &p.AppliedID, &p.appliedRev, &p.key, &p.by)
	if err == nil {
		err = json.Unmarshal(body, &p.Draft)
	}
	if err == nil {
		err = json.Unmarshal(evidence, &p.Evidence)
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
		list, err = store.Collect(rows, func(rows *sql.Rows) (proposal, error) { return scanProposal(rows) })
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"proposals": list})
	}
}

// dropStale removes the account's waiting suggestions that can no longer be accepted: each holds
// its project as it was, so one whose project has since changed or gone would only fail.
func dropStale(ctx context.Context, tx *sql.Tx, account int64) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM dream_proposals WHERE account_id=? AND status='pending' AND project_id IS NOT NULL
		AND NOT EXISTS(SELECT 1 FROM dream_projects p WHERE p.id=dream_proposals.project_id AND NOT p.archived
			AND p.version=json_extract(dream_proposals.body,'$.version'))`, account)
	return err
}

// addProposal stores a proposal unless its key is pending or was dismissed within the snooze.
func addProposal(ctx context.Context, tx *sql.Tx, account int64, p proposal) (proposal, bool, error) {
	if p.key != "" {
		var held bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_proposals WHERE account_id=? AND key=?
			AND (status='pending' OR (status='dismissed' AND decided_at>?)))`, account, p.key, time.Now().Add(-snooze).UnixMilli()).Scan(&held); err != nil || held {
			return p, false, err
		}
	}
	body, err := json.Marshal(p.Draft)
	if err != nil {
		return p, false, err
	}
	if p.Evidence == nil {
		p.Evidence = []int64{}
	}
	evidence, _ := json.Marshal(p.Evidence)
	stored, err := scanProposal(tx.QueryRowContext(ctx, `INSERT INTO dream_proposals(account_id,project_id,body,created_at,kind,key,title,why,evidence,proposed_by)
		VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING `+proposalFields, account, p.ProjectID, string(body), time.Now().UnixMilli(),
		p.Kind, p.key, p.Title, p.Why, string(evidence), p.by))
	return stored, err == nil, err
}

func (s *service) proposeProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		ProjectID *int64       `json:"projectId,omitempty"`
		Draft     projectInput `json:"draft"`
		Why       string       `json:"why,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !input.Draft.valid() || (input.ProjectID != nil && (*input.ProjectID <= 0 || input.Draft.Version <= 0)) || utf8.RuneCountInString(input.Why) > 160 {
		plugin.Problem(w, http.StatusBadRequest, "Provide a project name, brief and current version for proposed edits")
		return
	}
	ctx := r.Context()
	var p proposal
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p = proposal{by: "you", Kind: "project", Title: input.Draft.Name, Why: input.Why, ProjectID: input.ProjectID, Draft: input.Draft}
		if input.ProjectID != nil {
			current, err := getProject(ctx, tx, a.ID, *input.ProjectID)
			if err != nil {
				return err
			}
			if current.Archived || current.Version != input.Draft.Version {
				return errConflict
			}
			p.Kind = "brief"
		}
		var err error
		p, _, err = addProposal(ctx, tx, a.ID, p)
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", p)
		plugin.JSON(w, http.StatusCreated, p)
	}
}

func validReason(reason string) bool { return utf8.RuneCountInString(reason) <= maxReason }

func (s *service) decideProposal(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "card")
	if !ok {
		return
	}
	var input struct {
		Action string        `json:"action"`
		Reason string        `json:"reason,omitempty"`
		Draft  *projectInput `json:"draft,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if input.Action != "accept" && input.Action != "dismiss" || !validReason(input.Reason) || (input.Draft != nil && input.Action != "accept") {
		plugin.Problem(w, http.StatusBadRequest, "Choose accept, with optional edits, or dismiss with a reason of up to 200 characters")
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
		p.Status, p.Reason = "dismissed", strings.TrimSpace(input.Reason)
		if input.Action == "accept" {
			if input.Draft != nil {
				input.Draft.Version = p.Draft.Version
				p.Draft = *input.Draft
			}
			var projectID int64
			if p.ProjectID != nil {
				projectID = *p.ProjectID
			}
			// Writing the project drops its suggestions still waiting, which this one no longer is.
			if _, err := tx.ExecContext(ctx, "UPDATE dream_proposals SET status='accepted' WHERE id=?", id); err != nil {
				return err
			}
			stored, err := writeProject(ctx, tx, a.ID, projectID, p.Draft, change{by: p.by, why: p.Why})
			if err != nil {
				return err
			}
			p.Status, p.Reason, p.AppliedID, p.appliedRev = "accepted", "", &stored.ID, &stored.Version
			applied = &stored
		}
		body, _ := json.Marshal(p.Draft)
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status=?,reason=?,body=?,applied_id=?,applied_version=?,decided_at=?
			WHERE id=?`, p.Status, p.Reason, string(body), p.AppliedID, p.appliedRev, time.Now().UnixMilli(), id)
		return err
	})
	if errors.Is(err, plugin.ErrToolArguments) {
		plugin.Problem(w, http.StatusBadRequest, "Provide a valid project with the edits")
		return
	}
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", p)
		if applied != nil {
			s.Publish(a.ID, "project", map[string]any{"project": applied, "action": "saved"})
			s.signal(a.ID)
		}
		plugin.JSON(w, http.StatusOK, p)
	}
}

// clearInbox dismisses every pending proposal, snoozing each.
func (s *service) clearInbox(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Reason string `json:"reason,omitempty"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !validReason(input.Reason) {
		plugin.Problem(w, http.StatusBadRequest, "Say why in at most 200 characters")
		return
	}
	ctx := r.Context()
	var n int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE dream_proposals SET status='dismissed',reason=?,decided_at=? WHERE account_id=? AND status='pending'`,
			strings.TrimSpace(input.Reason), time.Now().UnixMilli(), a.ID)
		if err == nil {
			n, err = result.RowsAffected()
		}
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "proposal", map[string]any{"cleared": n})
		plugin.JSON(w, http.StatusOK, map[string]int64{"dismissed": n})
	}
}

func (s *service) undoProposal(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "card")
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
				if err := archiveProject(ctx, tx, a.ID, current.ID, change{by: "you", why: "Undid " + p.Title}); err != nil {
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
			// The project is as it was before the suggestion, one version on.
			if p.ProjectID != nil {
				p.Draft.Version = current.Version
			}
		}
		p.Status, p.Reason, p.AppliedID, p.appliedRev = "pending", "", nil, nil
		body, _ := json.Marshal(p.Draft)
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status='pending',reason='',body=?,applied_id=NULL,applied_version=NULL,decided_at=NULL
			WHERE id=?`, string(body), id)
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
