package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/database"
)

const (
	Learning     = "learning"
	Exploring    = "exploring"
	Paused       = "paused"
	Off          = "off"
	Waiting      = "waiting"
	QuotaReached = "quota_reached"
	Offline      = "offline"
)

var ErrRetry = errors.New("retry Studio Dream when Radiance returns")

// Withdraw takes cards still in status out of the deck.
func (s *Service) Withdraw(ctx context.Context, account int64, status string, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	list, _ := json.Marshal(ids)
	var withdrawn []int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards SET status='withdrawn' WHERE account_id=? AND status=?
			AND id IN (SELECT value FROM json_each(?)) RETURNING id`, account, status, string(list))
		if err != nil {
			return err
		}
		withdrawn, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	for _, id := range withdrawn {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "withdrawn"})
	}
	return err
}
