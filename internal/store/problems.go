package store

import (
	"context"
	"database/sql"
	"time"
)

// ProblemReport is a user-submitted interface or behaviour report kept for administrator triage.
type ProblemReport struct {
	ID          int64  `json:"id"`
	AccountID   int64  `json:"accountId"`
	AccountName string `json:"accountName"`
	Screen      string `json:"screen"`
	Route       string `json:"route"`
	Build       string `json:"build"`
	Device      string `json:"device"`
	Note        string `json:"note"`
	Target      string `json:"target,omitempty"`
	BatchID     string `json:"batchId,omitempty"`
	CreatedAt   int64  `json:"createdAt"`
}

// ProblemEntry is one report submitted by an authenticated account.
type ProblemEntry struct {
	Screen string `json:"screen,omitempty"`
	Route  string `json:"route,omitempty"`
	Build  string `json:"build,omitempty"`
	Device string `json:"device,omitempty"`
	Note   string `json:"note"`
	Target string `json:"target,omitempty"`
}

// AddProblemReports records one or more problem reports for an account in one transaction.
func (s *Store) AddProblemReports(ctx context.Context, account int64, batchID string, items []ProblemEntry) ([]ProblemReport, error) {
	saved := make([]ProblemReport, 0, len(items))
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var name string
		if err := tx.QueryRowContext(ctx, "SELECT name FROM accounts WHERE id=?", account).Scan(&name); err != nil {
			return err
		}
		now := time.Now().UnixMilli()
		for _, item := range items {
			var id int64
			err := tx.QueryRowContext(ctx, `INSERT INTO problem_reports
				(account_id, screen, route, build, device, note, target, batch_id, created_at)
				VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`,
				account, item.Screen, item.Route, item.Build, item.Device, item.Note, item.Target, batchID, now,
			).Scan(&id)
			if err != nil {
				return err
			}
			saved = append(saved, ProblemReport{
				ID:          id,
				AccountID:   account,
				AccountName: name,
				Screen:      item.Screen,
				Route:       item.Route,
				Build:       item.Build,
				Device:      item.Device,
				Note:        item.Note,
				Target:      item.Target,
				BatchID:     batchID,
				CreatedAt:   now,
			})
		}
		return nil
	})
	return saved, err
}

// ProblemReports lists open problem reports newest first for administrator triage.
func (s *Store) ProblemReports(ctx context.Context, actor int64) ([]ProblemReport, error) {
	var reports []ProblemReport
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT p.id, p.account_id, coalesce(a.name, ''),
			p.screen, p.route, p.build, p.device, p.note, p.target, p.batch_id, p.created_at
			FROM problem_reports p
			LEFT JOIN accounts a ON a.id = p.account_id
			ORDER BY p.created_at DESC, p.id DESC`)
		if err != nil {
			return err
		}
		reports, err = Collect(rows, func(rows *sql.Rows) (ProblemReport, error) {
			var r ProblemReport
			err := rows.Scan(&r.ID, &r.AccountID, &r.AccountName, &r.Screen, &r.Route, &r.Build, &r.Device, &r.Note, &r.Target, &r.BatchID, &r.CreatedAt)
			return r, err
		})
		return err
	})
	return reports, err
}

// DeleteProblemReport dismisses a single problem report.
func (s *Store) DeleteProblemReport(ctx context.Context, actor, id int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, "DELETE FROM problem_reports WHERE id=?", id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return sql.ErrNoRows
		}
		return nil
	})
}

// ClearProblemReports dismisses all open problem reports.
func (s *Store) ClearProblemReports(ctx context.Context, actor int64) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM problem_reports")
		return err
	})
}
