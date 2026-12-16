package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type PushDevice struct {
	ID           string `json:"id"`
	Label        string `json:"label"`
	SubscribedAt int64  `json:"subscribedAt"`
}

type PushSubscription struct {
	PushDevice
	Endpoint string `json:"-"`
	Auth     string `json:"-"`
	P256DH   string `json:"-"`
}

type PushPreferences struct {
	ChatReply   bool `json:"chatReply"`
	JobDone     bool `json:"jobDone"`
	JobFailed   bool `json:"jobFailed"`
	DreamQuota  bool `json:"dreamQuota"`
	DreamPaused bool `json:"dreamPaused"`
}

var ErrPushEndpointConflict = errors.New("This push destination is already registered")

func (s *Store) SavePushSubscription(ctx context.Context, account int64, sub PushSubscription) (PushDevice, error) {
	device := sub.PushDevice
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var owner int64
		var id, auth, key string
		err := tx.QueryRowContext(ctx, "SELECT account_id,device_id,auth,p256dh FROM push_subscriptions WHERE endpoint=?", sub.Endpoint).Scan(&owner, &id, &auth, &key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil && (owner != account || id != device.ID) {
			if auth != sub.Auth || key != sub.P256DH {
				return ErrPushEndpointConflict
			}
			if _, err = tx.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE endpoint=?", sub.Endpoint); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO push_subscriptions(account_id,device_id,label,endpoint,auth,p256dh,subscribed_at)
		  VALUES (?,?,?,?,?,?,?)
		  ON CONFLICT(account_id,device_id) DO UPDATE SET label=excluded.label,endpoint=excluded.endpoint,
		    auth=excluded.auth,p256dh=excluded.p256dh,
		    subscribed_at=CASE WHEN endpoint=excluded.endpoint AND auth=excluded.auth AND p256dh=excluded.p256dh THEN subscribed_at
		      ELSE max(subscribed_at+1,excluded.subscribed_at) END RETURNING subscribed_at`,
			account, device.ID, device.Label, sub.Endpoint, sub.Auth, sub.P256DH, time.Now().UnixMilli()).Scan(&device.SubscribedAt)
	})
	return device, err
}

func (s *Store) PushSubscriptions(ctx context.Context, account int64) ([]PushSubscription, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT device_id,label,endpoint,auth,p256dh,subscribed_at FROM push_subscriptions
		WHERE account_id=? ORDER BY subscribed_at,device_id`, account)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (PushSubscription, error) {
		var sub PushSubscription
		err := rows.Scan(&sub.ID, &sub.Label, &sub.Endpoint, &sub.Auth, &sub.P256DH, &sub.SubscribedAt)
		return sub, err
	})
}

func (s *Store) DeletePushSubscription(ctx context.Context, account int64, id string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE account_id=? AND device_id=?", account, id)
	return err
}

func (s *Store) ExpirePushSubscription(ctx context.Context, account int64, sub PushSubscription) error {
	_, err := s.write.ExecContext(ctx, `DELETE FROM push_subscriptions
		WHERE account_id=? AND device_id=? AND endpoint=? AND auth=? AND p256dh=? AND subscribed_at=?`,
		account, sub.ID, sub.Endpoint, sub.Auth, sub.P256DH, sub.SubscribedAt)
	return err
}

func (s *Store) PushPreferences(ctx context.Context, account int64) (PushPreferences, error) {
	// An account that never chose hears about its own generations.
	prefs := PushPreferences{ChatReply: true, JobDone: true, JobFailed: true}
	err := s.read.QueryRowContext(ctx, `SELECT chat_reply,job_done,job_failed,dream_quota,dream_paused FROM push_preferences WHERE account_id=?`, account).
		Scan(&prefs.ChatReply, &prefs.JobDone, &prefs.JobFailed, &prefs.DreamQuota, &prefs.DreamPaused)
	if errors.Is(err, sql.ErrNoRows) {
		return prefs, nil
	}
	return prefs, err
}

// AddPushUnread counts one more unseen finished-job notification and returns the total.
func (s *Store) AddPushUnread(ctx context.Context, account int64) (int, error) {
	var unread int
	err := s.write.QueryRowContext(ctx, `INSERT INTO push_preferences(account_id,job_done,job_failed,dream_quota,dream_paused,unread)
		VALUES (?,1,1,0,0,1) ON CONFLICT(account_id) DO UPDATE SET unread=unread+1 RETURNING unread`, account).Scan(&unread)
	return unread, err
}

func (s *Store) ClearPushUnread(ctx context.Context, account int64) error {
	_, err := s.write.ExecContext(ctx, `UPDATE push_preferences SET unread=0 WHERE account_id=?`, account)
	return err
}

func (s *Store) SetPushPreferences(ctx context.Context, account int64, prefs PushPreferences) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO push_preferences(account_id,chat_reply,job_done,job_failed,dream_quota,dream_paused) VALUES (?,?,?,?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET chat_reply=excluded.chat_reply,job_done=excluded.job_done,job_failed=excluded.job_failed,
		dream_quota=excluded.dream_quota,dream_paused=excluded.dream_paused`, account, prefs.ChatReply, prefs.JobDone, prefs.JobFailed, prefs.DreamQuota, prefs.DreamPaused)
	return err
}
