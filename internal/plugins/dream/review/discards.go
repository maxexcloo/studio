package review

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// AcceptDiscard keeps a passed result after all, taking back what its pass taught and any dislike it
// set, but for a verdict given anew since.
func (s *Service) AcceptDiscard(ctx context.Context, a accounts.Account, in wire.Named) (plugin.None, error) {
	var card int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var previous *string
		var rating *int64
		err := tx.QueryRowContext(ctx, `SELECT m.card_id,(SELECT v.previous FROM media_verdicts v WHERE v.media_id=x.id AND `+verdictStands+`),c.rating_id FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			JOIN media x ON x.id=m.media_id WHERE m.media_id=? AND m.choice='pass' AND c.account_id=? AND x.deleted_at IS NULL`, in.ID, a.ID).
			Scan(&card, &previous, &rating)
		if err != nil {
			return err
		}
		if previous != nil {
			if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at) SELECT id,verdict,? FROM media WHERE id=?",
				time.Now().UnixMilli(), in.ID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", *previous, in.ID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET hidden=0 WHERE id=? AND account_id=?", in.ID, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_members SET choice='keep',previous_verdict=NULL WHERE card_id=? AND media_id=?", card, in.ID); err != nil {
			return err
		}
		if rating != nil {
			if err := s.Taste().Unrate(ctx, tx, a.ID, []int64{*rating}, in.ID); err != nil {
				return err
			}
		}
		// What the card's other disliked results show stays learnt.
		rows, err := tx.QueryContext(ctx, `SELECT m.media_id FROM dream_members m JOIN media x ON x.id=m.media_id
			WHERE m.card_id=? AND m.choice='pass' AND x.verdict='hide'`, card)
		if err != nil {
			return err
		}
		disliked, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		if err != nil {
			return err
		}
		return s.Taste().Unpass(ctx, tx, a.ID, card, disliked...)
	})
	if err == nil {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: card, Status: "decided", TasteChanged: true, GalleryAdded: &[]int64{in.ID}})
	}
	return plugin.None{}, err
}

type DeleteDiscardsQuery struct {
	All string `json:"-" query:"all"`
}

// DeleteDiscards removes passed results and their files for good and tells each card's views its
// results went. Results Dream set aside itself stay until reviewed (viewed or decided by the user),
// unless all=true is asked. Their rows stay, hidden, so what Dream and Taste learnt lasts.
func (s *Service) DeleteDiscards(ctx context.Context, a accounts.Account, in DeleteDiscardsQuery) (wire.Deleted, error) {
	includeAll := in.All == "true" || in.All == "1"
	var ids []int64
	cards := map[int64][]int64{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		reviewed := ""
		if !includeAll {
			reviewed = " AND (c.decided_by='you' OR m.viewed_at IS NOT NULL)"
		}
		rows, err := tx.QueryContext(ctx, `SELECT c.id,m.id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			JOIN media m ON m.id=dm.media_id WHERE c.account_id=?1 AND m.account_id=?1 AND dm.choice='pass'
			AND c.status='decided' AND m.hidden AND m.deleted_at IS NULL`+reviewed+` ORDER BY m.id`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var card, id int64
			if err := rows.Scan(&card, &id); err != nil {
				return err
			}
			ids = append(ids, id)
			cards[card] = append(cards[card], id)
		}
		return rows.Err()
	})
	if err != nil {
		return wire.Deleted{}, err
	}
	for _, id := range ids {
		if err := s.Media.Retire(ctx, a.ID, id); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return wire.Deleted{}, err
		}
	}
	for card, removed := range cards {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: card, Status: "decided", GalleryRemoved: &removed})
	}
	return wire.Deleted{Deleted: len(ids)}, nil
}
