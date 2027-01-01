package proposals

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

var proposalChanged = events.Of[wire.ProposalChange]("dream.proposal")

const (
	proposalFields = "id,kind,title,why,project_id,body,evidence,status,reason,created_at,applied_id,applied_version,key,proposed_by,examples,scope,merge_id"
	maxReason      = 200
	snooze         = 14 * 24 * time.Hour
)

func scanProposal(row interface{ Scan(...any) error }) (wire.Proposal, error) {
	var p wire.Proposal
	var body, evidence, examples []byte
	err := row.Scan(&p.ID, &p.Kind, &p.Title, &p.Why, &p.ProjectID, &body, &evidence, &p.Status, &p.Reason, &p.CreatedAt, &p.AppliedID, &p.AppliedRev, &p.Key, &p.By,
		&examples, &p.Scope, &p.MergeID)
	if err == nil {
		err = json.Unmarshal(body, &p.Draft)
	}
	if err == nil {
		err = json.Unmarshal(examples, &p.Examples)
	}
	if err == nil {
		err = json.Unmarshal(evidence, &p.Evidence)
	}
	return p, err
}

type InboxQuery struct {
	Status string `json:"-" query:"status"`
}

func (s *Service) Inbox(ctx context.Context, a accounts.Account, in InboxQuery) (wire.ProposalList, error) {
	status := cmp.Or(in.Status, "pending")
	if status != "pending" && status != "accepted" && status != "dismissed" {
		return wire.ProposalList{}, plugin.ToolError{Message: "Invalid proposal status"}
	}
	list := []wire.Proposal{}
	steering, err := s.Taste().Steering(ctx, a.ID, "")
	if err != nil {
		return wire.ProposalList{}, err
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+proposalFields+` FROM dream_proposals
			WHERE account_id=? AND status=? ORDER BY id DESC LIMIT 100`, a.ID, status)
		if err != nil {
			return err
		}
		list, err = database.Collect(rows, func(rows *sql.Rows) (wire.Proposal, error) {
			p, err := scanProposal(rows)
			if p.Status == "pending" {
				p.GoesAt = p.CreatedAt + projects.StaleAfter.Milliseconds()
			}
			return p, err
		})
		if err == nil && status == "pending" {
			list, err = standing(ctx, tx, a.ID, list, steering)
		}
		return err
	})
	return wire.ProposalList{Proposals: list}, err
}

// standing is the waiting suggestions without those of Dream's whose brief names what the account's Taste never
// includes, which may have been marked since, but for what the projects they start from say already. They wait
// unseen, and show again if the mark goes.
func standing(ctx context.Context, tx *sql.Tx, account int64, list []wire.Proposal, steering taste.Steering) ([]wire.Proposal, error) {
	if len(steering.Phrases()) == 0 {
		return list, nil
	}
	out := []wire.Proposal{}
	for _, p := range list {
		if p.By != "dream" {
			out = append(out, p)
			continue
		}
		var from []wire.Project
		for _, id := range []*int64{p.ProjectID, p.MergeID} {
			if id == nil {
				continue
			}
			project, err := projects.GetProject(ctx, tx, account, *id)
			if err != nil {
				return nil, err
			}
			from = append(from, project)
		}
		if taste.Unwanted(strings.Join([]string{p.Draft.Name, p.Draft.Brief.Description, p.Draft.Brief.Styles}, "\n"), allowing(steering, from).Phrases()) == "" {
			out = append(out, p)
		}
	}
	return out, nil
}

// addProposal stores a proposal unless its key is pending or was dismissed within the snooze.
func addProposal(ctx context.Context, tx *sql.Tx, account int64, p wire.Proposal) (wire.Proposal, bool, error) {
	if p.Key != "" {
		var held bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_proposals WHERE account_id=? AND key=?
			AND (status='pending' OR (status='dismissed' AND decided_at>?)))`, account, p.Key, time.Now().Add(-snooze).UnixMilli()).Scan(&held); err != nil || held {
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
	if p.Examples == nil {
		p.Examples = []string{}
	}
	examples, _ := json.Marshal(p.Examples)
	stored, err := scanProposal(tx.QueryRowContext(ctx, `INSERT INTO dream_proposals(account_id,project_id,body,created_at,kind,key,title,why,evidence,proposed_by,examples,scope,merge_id)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING `+proposalFields, account, p.ProjectID, string(body), time.Now().UnixMilli(),
		p.Kind, p.Key, p.Title, p.Why, string(evidence), p.By, string(examples), p.Scope, p.MergeID))
	return stored, err == nil, err
}

func validReason(reason string) bool { return utf8.RuneCountInString(reason) <= maxReason }

func (s *Service) DecideProposal(ctx context.Context, a accounts.Account, in wire.ProposalForm) (wire.Proposal, error) {
	if in.Action != "accept" && in.Action != "dismiss" || !validReason(in.Reason) || (in.Draft != nil && in.Action != "accept") {
		return wire.Proposal{}, plugin.ToolError{Message: "Choose accept, with optional edits, or dismiss with a reason of up to 200 characters"}
	}
	var p wire.Proposal
	var applied *wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, "SELECT "+proposalFields+" FROM dream_proposals WHERE account_id=? AND id=?", a.ID, in.ID))
		if err != nil {
			return err
		}
		if p.Status != "pending" {
			return core.ErrConflict
		}
		p.Status, p.Reason = "dismissed", strings.TrimSpace(in.Reason)
		if in.Action == "accept" {
			if in.Draft != nil {
				in.Draft.Version = p.Draft.Version
				p.Draft = *in.Draft
			}
			var projectID int64
			if p.ProjectID != nil {
				projectID = *p.ProjectID
			}
			// Writing the project drops its suggestions still waiting, which this one no longer is.
			if _, err := tx.ExecContext(ctx, "UPDATE dream_proposals SET status='accepted' WHERE id=?", in.ID); err != nil {
				return err
			}
			stored, err := acceptProposal(ctx, tx, a.ID, projectID, p, in.Draft != nil)
			if err != nil {
				return err
			}
			p.Status, p.Reason, p.AppliedID, p.AppliedRev = "accepted", "", &stored.ID, &stored.Version
			// A project suggested from a chat takes that chat with it.
			if chat, ok := strings.CutPrefix(p.Key, "chat:"); ok {
				if err := projects.Attach(ctx, tx, a.ID, chat, stored.ID); err != nil {
					return err
				}
			}
			applied = &stored
		}
		body, _ := json.Marshal(p.Draft)
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status=?,reason=?,body=?,applied_id=?,applied_version=?,decided_at=?
			WHERE id=?`, p.Status, p.Reason, string(body), p.AppliedID, p.AppliedRev, time.Now().UnixMilli(), in.ID)
		return err
	})
	if errors.Is(err, plugin.ErrToolArguments) {
		return wire.Proposal{}, plugin.ToolError{Message: "Provide a valid project with the edits"}
	}
	if err != nil {
		return wire.Proposal{}, err
	}
	proposalChanged.Publish(s.Publish, a.ID, wire.ProposalChange{ID: p.ID, Status: p.Status})
	if applied != nil {
		projects.ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: applied.ID, Action: "saved"})
		s.Signal(a.ID)
	}
	return p, nil
}

// ClearInbox dismisses every pending proposal, snoozing each.
func (s *Service) ClearInbox(ctx context.Context, a accounts.Account, in wire.InboxReason) (wire.Dismissed, error) {
	if !validReason(in.Reason) {
		return wire.Dismissed{}, plugin.ToolError{Message: "Say why in at most 200 characters"}
	}
	ids := []int64{}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE dream_proposals SET status='dismissed',reason=?,decided_at=?
			WHERE account_id=? AND status='pending' RETURNING id`, strings.TrimSpace(in.Reason), time.Now().UnixMilli(), a.ID)
		if err != nil {
			return err
		}
		ids, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	if err == nil {
		proposalChanged.Publish(s.Publish, a.ID, wire.ProposalChange{Cleared: int64(len(ids))})
	}
	return wire.Dismissed{Dismissed: len(ids), IDs: ids}, err
}

func (s *Service) UndoProposal(ctx context.Context, a accounts.Account, in wire.Named) (wire.Proposal, error) {
	var p wire.Proposal
	var reverted *wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = scanProposal(tx.QueryRowContext(ctx, "SELECT "+proposalFields+" FROM dream_proposals WHERE account_id=? AND id=?", a.ID, in.ID))
		if err != nil {
			return err
		}
		if p.Status == "pending" {
			return core.ErrConflict
		}
		if p.Status == "accepted" {
			if p.AppliedID == nil || p.AppliedRev == nil {
				return core.ErrConflict
			}
			current, err := projects.GetProject(ctx, tx, a.ID, *p.AppliedID)
			if err != nil {
				return err
			}
			if current.Archived || current.Version != *p.AppliedRev {
				return core.ErrConflict
			}
			if p.ProjectID == nil || p.Kind == "restore" {
				if err := projects.ArchiveProject(ctx, tx, a.ID, current.ID, projects.Change{By: "you", Why: "Undid " + p.Title}); err != nil {
					return err
				}
				current, err = projects.GetProject(ctx, tx, a.ID, current.ID)
			} else {
				current, err = projects.RevertProject(ctx, tx, a.ID, current.ID)
			}
			// Undoing a merge brings its other project back.
			if err == nil && p.MergeID != nil {
				_, err = projects.RevertProject(ctx, tx, a.ID, *p.MergeID)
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
		p.Status, p.Reason, p.AppliedID, p.AppliedRev = "pending", "", nil, nil
		body, _ := json.Marshal(p.Draft)
		_, err = tx.ExecContext(ctx, `UPDATE dream_proposals SET status='pending',reason='',body=?,applied_id=NULL,applied_version=NULL,decided_at=NULL
			WHERE id=?`, string(body), in.ID)
		return err
	})
	if err != nil {
		return wire.Proposal{}, err
	}
	proposalChanged.Publish(s.Publish, a.ID, wire.ProposalChange{ID: p.ID, Status: p.Status})
	if reverted != nil {
		projects.ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: reverted.ID, Action: "restored"})
		s.Signal(a.ID)
	}
	return p, nil
}

// acceptProposal applies an accepted suggestion: a restore brings its archived project back, then
// takes any edits; a merge writes the joined brief into one project and archives the other; any
// other writes its draft.
func acceptProposal(ctx context.Context, tx *sql.Tx, account, id int64, p wire.Proposal, edited bool) (wire.Project, error) {
	by := projects.Change{By: p.By, Why: p.Why}
	if p.Kind == "restore" {
		restored, err := projects.RevertProject(ctx, tx, account, id)
		if err != nil || !edited {
			return restored, err
		}
		p.Draft.Version = restored.Version
	}
	stored, err := projects.WriteProject(ctx, tx, account, id, p.Draft, by)
	if err == nil && p.MergeID != nil {
		if err = projects.ArchiveProject(ctx, tx, account, *p.MergeID, by); err == nil {
			stored, err = projects.GetProject(ctx, tx, account, stored.ID)
		}
	}
	return stored, err
}
