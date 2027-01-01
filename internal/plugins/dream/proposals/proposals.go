// Package proposals suggests changes to Dream's projects and holds them in the inbox until decided.
package proposals

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Proposal batches run at most every batchGap per account; Dream keeps at most pendingLimit
// proposals waiting, perProject per project, and makes at most dailyLimit a day.
const (
	batchGap     = 6 * time.Hour
	pendingLimit = 6
	perProject   = 1
	dailyLimit   = 4
	// A project with judgedLeast recent likes and passes (accepts count for neither) proposes a pause below likeLow or more turns from likeHigh.
	judgedLeast = 12
	likeLow     = .2
	likeHigh    = .6
	// issueLeast reports of one issue, or missLeast misses among the latest 12 reviewed results, propose a brief edit.
	issueLeast = 3
	missLeast  = 4
	MissScore  = 4
	// likesLeast liked results let Dream propose a project from a clear recurring theme, and
	// chatLeast liked in one chat a project that carries the chat on.
	likesLeast = 8
	chatLeast  = 4
	// keptLeast of a project's results liked within the snooze propose a brief edit towards them.
	keptLeast = 6
	// shownDeclined is how many declined or waiting suggestions the writer is told to keep clear of.
	shownDeclined = 20
)

// ObserveMark hears gallery marks: a reported result may make a proposal.
func (s *Service) ObserveMark(account int64, value any) {
	if m, ok := value.(items.Media); ok && m.Issue != "" {
		s.Proposals.Signal(account)
	}
}

// Startup re-arms the batches deferred before a restart.
func (s *Service) Startup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT account_id,due_at FROM dream_inbox_runs WHERE due_at IS NOT NULL")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, due int64
			if err := rows.Scan(&id, &due); err != nil {
				return err
			}
			s.Proposals.Schedule(id, time.UnixMilli(due))
		}
		return rows.Err()
	})
}

func (s *Service) Step(ctx context.Context, account int64) error {
	if _, busy := s.batching.LoadOrStore(account, struct{}{}); busy {
		// Suggest Now is running this account's batch; retrying finds it fresh and defers.
		return core.ErrRetry
	}
	defer s.batching.Delete(account)
	var ran int64
	var used bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT coalesce((SELECT ran_at FROM dream_inbox_runs WHERE account_id=?1),0),
			EXISTS(SELECT 1 FROM dream_accounts WHERE account_id=?1) OR EXISTS(SELECT 1 FROM dream_cards WHERE account_id=?1)`, account).Scan(&ran, &used)
	})
	// An account that never used Dream gets no suggestions it didn't ask for.
	if err != nil || !used {
		return err
	}
	if due := time.UnixMilli(ran).Add(batchGap); time.Now().Before(due) {
		// The due time is kept so a restart re-arms the deferred batch.
		err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "UPDATE dream_inbox_runs SET due_at=? WHERE account_id=?", due.UnixMilli(), account)
			return err
		})
		s.Proposals.Schedule(account, due)
		return err
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
		return nil
	}
	if err != nil {
		return err
	}
	// A batch the Inbox has no room for writes nothing and waits for the next signal.
	if pending, today, err := s.inboxCounts(ctx, a.ID); err != nil || pending >= pendingLimit || today >= dailyLimit {
		return err
	}
	_, err = s.proposeBatch(ctx, a)
	return err
}

// Suggest runs the account's proposal batch now, as Suggest Now does, within the Inbox's limits,
// and answers the proposals it made.
func (s *Service) Suggest(ctx context.Context, a accounts.Account, _ plugin.None) (wire.ProposalList, error) {
	if _, busy := s.batching.LoadOrStore(a.ID, struct{}{}); busy {
		return wire.ProposalList{}, plugin.Refuse(http.StatusConflict, "Dream is already making suggestions")
	}
	defer s.batching.Delete(a.ID)
	pending, today, err := s.inboxCounts(ctx, a.ID)
	if err != nil {
		return wire.ProposalList{}, err
	}
	if pending >= pendingLimit {
		return wire.ProposalList{}, plugin.Refuse(http.StatusConflict, fmt.Sprintf("The Inbox already holds %d proposals; accept or dismiss some first", pendingLimit))
	}
	if today >= dailyLimit {
		return wire.ProposalList{}, plugin.Refuse(http.StatusTooManyRequests, fmt.Sprintf("Dream made its %d suggestions for today", dailyLimit))
	}
	made, err := s.proposeBatch(ctx, a)
	return wire.ProposalList{Proposals: made}, err
}

// inboxCounts are how many proposals wait and how many Dream made today, once stale ones are gone.
func (s *Service) inboxCounts(ctx context.Context, account int64) (pending, today int, err error) {
	steering, err := s.Taste().Steering(ctx, account, "")
	if err != nil {
		return 0, 0, err
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		if err = projects.DropStale(ctx, tx, account); err == nil {
			var shown []wire.Proposal
			shown, today, err = inboxNow(ctx, tx, account, steering)
			pending = len(shown)
		}
		return err
	})
	return pending, today, err
}

// inboxNow are the account's waiting proposals, without those its Taste hides (standing), which it couldn't
// decide to make room, and how many Dream made today.
func inboxNow(ctx context.Context, tx *sql.Tx, account int64, steering taste.Steering) (waiting []wire.Proposal, today int, err error) {
	start, _ := core.LocalDay(time.Now())
	if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_proposals WHERE account_id=? AND created_at>=? AND key!=''", account, start.UnixMilli()).Scan(&today); err != nil {
		return nil, 0, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+proposalFields+" FROM dream_proposals WHERE account_id=? AND status='pending'", account)
	if err != nil {
		return nil, 0, err
	}
	if waiting, err = database.Collect(rows, func(rows *sql.Rows) (wire.Proposal, error) { return scanProposal(rows) }); err != nil {
		return nil, 0, err
	}
	waiting, err = standing(ctx, tx, account, waiting, steering)
	return waiting, today, err
}

// proposeBatch adds the proposals Dream finds that aren't snoozed or waiting, within the Inbox's
// limits, and publishes each. Callers hold the account in batching.
func (s *Service) proposeBatch(ctx context.Context, a accounts.Account) ([]wire.Proposal, error) {
	drafted, err := s.drafts(ctx, a)
	if err != nil && !errors.Is(err, choosing.ErrNoModel) {
		// What the text model didn't write waits for the next batch; the rest go ahead.
		slog.Warn("Dream's suggestions were cut short", "account", a.ID, "written", len(drafted), "error", err)
	}
	steering, err := s.Taste().Steering(ctx, a.ID, "")
	if err != nil {
		return nil, err
	}
	made := []wire.Proposal{}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_inbox_runs(account_id,ran_at) VALUES (?,?)
			ON CONFLICT(account_id) DO UPDATE SET ran_at=excluded.ran_at,due_at=NULL`,
			a.ID, time.Now().UnixMilli()); err != nil {
			return err
		}
		candidates, err := ruleProposals(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if err := projects.DropStale(ctx, tx, a.ID); err != nil {
			return err
		}
		waiting, today, err := inboxNow(ctx, tx, a.ID, steering)
		if err != nil {
			return err
		}
		for _, p := range append(candidates, drafted...) {
			if len(waiting) >= pendingLimit || today >= dailyLimit {
				break
			}
			if p.ProjectID != nil {
				here := 0
				for _, w := range waiting {
					if w.ProjectID != nil && *w.ProjectID == *p.ProjectID {
						here++
					}
				}
				if here >= perProject {
					continue
				}
			}
			stored, added, err := addProposal(ctx, tx, a.ID, p)
			if err != nil {
				return err
			}
			if added {
				made, waiting = append(made, stored), append(waiting, stored)
				today++
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, p := range made {
		proposalChanged.Publish(s.Publish, a.ID, wire.ProposalChange{ID: p.ID, Status: p.Status})
	}
	return made, nil
}
