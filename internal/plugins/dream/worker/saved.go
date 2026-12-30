package worker

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// What a person likes or imports from Civitai or Reddit waits as one card each (source "saved"), which
// closely recreates it or only draws on it, by turns. Its card is made in the love cards' lane, one in
// loveEvery, so saving many at once never crowds out the mix; it is written only as it is made.

// savedWaiting is how many saved cards wait at once, as many as Dream reads of what they saved for
// project suggestions. The oldest give way, so the lane, a quarter of what Dream makes, keeps to
// what they saved lately.
const savedWaiting = 40

// SavesChanged hears what an account saved on an outside site, or no longer keeps.
func (s *Service) SavesChanged(account int64, value any) {
	saves, ok := value.(plugin.Saves)
	if !ok {
		return
	}
	var err error
	if saves.Removed {
		err = s.unsaved(s.Context, account, saves)
	} else {
		err = s.queueSaved(s.Context, account, saves)
	}
	if err != nil && s.Context.Err() == nil {
		slog.Warn("Dream could not keep up with what was saved", "account", account, "site", saves.Site, "error", err)
	}
}

// unsaved withdraws the waiting cards of what was unliked or hidden; one already making finishes.
func (s *Service) unsaved(ctx context.Context, account int64, saves plugin.Saves) error {
	keys := make([]string, len(saves.Items))
	for i, item := range saves.Items {
		keys[i] = item.Key
	}
	list, _ := json.Marshal(keys)
	var ids []int64
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		ids, err = cardIDs(tx.QueryContext(ctx, `SELECT id FROM dream_cards WHERE account_id=? AND source='saved' AND status='pending'
			AND inputs->>'$.saved.site'=? AND inputs->>'$.saved.key' IN (SELECT value FROM json_each(?))`, account, saves.Site, string(list)))
		return err
	}); err != nil {
		return err
	}
	return s.Withdraw(ctx, account, "pending", ids)
}

// queueSaved queues a card for each item just saved, where Dream learns from its site and makes its
// kind. An item gets one card, however often it is liked and imported; an import joins the card its
// like already made.
func (s *Service) queueSaved(ctx context.Context, account int64, saves plugin.Saves) error {
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !a.Access.Features["dream"] {
		return nil
	}
	if err != nil {
		return err
	}
	var state wire.AccountState
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		state, err = s.ReadState(ctx, tx, a)
		return err
	}); err != nil {
		return err
	}
	// Version 0 is an account that never set Dream up.
	if state.TurnedOff || state.Version == 0 && state.Paused || !slices.Contains(s.SavedSites(state.Settings), saves.Site) {
		return nil
	}
	providers := map[string]provenance.Provider{}
	for _, kind := range []string{"image", "video"} {
		if home := s.Home(ctx, state, kind); state.Makes(s.Settings, kind) && s.Runs(ctx, kind, home) {
			providers[kind] = home
		}
	}
	var added, dropped []int64
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		added, dropped = nil, nil
		// Turns go on from the last saved card, whatever came of it.
		var recreated bool
		if err := tx.QueryRowContext(ctx, `SELECT coalesce(inputs->>'$.saved.recreate',0) FROM dream_cards WHERE account_id=? AND source='saved' ORDER BY id DESC LIMIT 1`, account).
			Scan(&recreated); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		// The newest is saved last, so the oldest cards are always the oldest saves.
		for _, item := range slices.Backward(saves.Items) {
			provider, makes := providers[item.Kind]
			if !makes || item.Key == "" {
				continue
			}
			var media *int64
			if item.MediaID > 0 {
				media = &item.MediaID
			}
			var id int64
			err := tx.QueryRowContext(ctx, `SELECT id FROM dream_cards WHERE account_id=? AND source='saved' AND status!='withdrawn'
				AND inputs->>'$.saved.site'=? AND inputs->>'$.saved.key'=? LIMIT 1`, account, saves.Site, item.Key).Scan(&id)
			if err == nil {
				if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET source_id=coalesce(source_id,?) WHERE id=? AND status='pending'", media, id); err != nil {
					return err
				}
				continue
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			recreated = !recreated
			saved := wire.SavedInput{Site: saves.Site, Key: item.Key, Kind: item.Kind, Recreate: recreated}
			inputs, _ := json.Marshal(wire.Inputs{Saved: &saved})
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,source_id,created_at,provider,inputs)
				VALUES (?,'single',1,'saved',?,'pending','',?,?,?,?,?) RETURNING id`, account, item.Kind, generate.SavedReason(saved), media, time.Now().UnixMilli(), provider, string(inputs)).Scan(&id); err != nil {
				return err
			}
			added = append(added, id)
		}
		var err error
		dropped, err = cardIDs(tx.QueryContext(ctx, `UPDATE dream_cards SET status='withdrawn' WHERE id IN
			(SELECT id FROM dream_cards WHERE account_id=? AND source='saved' AND status='pending' ORDER BY id DESC LIMIT -1 OFFSET ?) RETURNING id`, account, savedWaiting))
		return err
	})
	if err != nil {
		return err
	}
	for _, id := range added {
		if !slices.Contains(dropped, id) {
			plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "pending"})
		}
	}
	for _, id := range dropped {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "withdrawn"})
	}
	if len(added) > 0 {
		s.Signal(account)
	}
	return nil
}

// staleSaved are the waiting saved cards whose site Dream no longer learns from, or whose import was
// deleted or disliked since.
func staleSaved(ctx context.Context, tx *sql.Tx, account int64, sites []string) ([]int64, error) {
	list, _ := json.Marshal(sites)
	return cardIDs(tx.QueryContext(ctx, `SELECT c.id FROM dream_cards c LEFT JOIN media m ON m.id=c.source_id
		WHERE c.account_id=? AND c.source='saved' AND c.status='pending' AND (c.inputs->>'$.saved.site' NOT IN (SELECT value FROM json_each(?))
			OR m.deleted_at IS NOT NULL OR m.verdict='hide')`, account, string(list)))
}

func cardIDs(rows *sql.Rows, err error) ([]int64, error) {
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}
