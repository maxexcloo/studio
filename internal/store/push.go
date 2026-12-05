package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const (
	PushWeb  = "web"
	PushAPNS = "apns"
)

type PushDevice struct {
	// Environment is the APNs environment an iPhone app build registered its token for.
	Environment  string `json:"environment,omitempty"`
	ID           string `json:"id"`
	Label        string `json:"label"`
	Provider     string `json:"provider"`
	SubscribedAt int64  `json:"subscribedAt"`
}

type PushSubscription struct {
	PushDevice
	Endpoint string `json:"-"`
	Auth     string `json:"-"`
	P256DH   string `json:"-"`
}

type PushPreferences struct {
	JobDone     bool `json:"jobDone"`
	JobFailed   bool `json:"jobFailed"`
	DreamQuota  bool `json:"dreamQuota"`
	DreamPaused bool `json:"dreamPaused"`
}

var ErrPushEndpointConflict = errors.New("this push destination is already registered")

func (s *Store) SavePushSubscription(ctx context.Context, account int64, sub PushSubscription) (PushDevice, error) {
	device := sub.PushDevice
	err := s.Write(ctx, func(tx *sql.Tx) error {
		var owner int64
		var id, provider, auth, key string
		err := tx.QueryRowContext(ctx, "SELECT account_id,device_id,provider,auth,p256dh FROM push_subscriptions WHERE endpoint=?", sub.Endpoint).Scan(&owner, &id, &provider, &auth, &key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil && (owner != account || id != device.ID) {
			if provider != device.Provider || auth != sub.Auth || key != sub.P256DH {
				return ErrPushEndpointConflict
			}
			if _, err = tx.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE endpoint=?", sub.Endpoint); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO push_subscriptions(account_id,device_id,label,endpoint,auth,p256dh,subscribed_at,provider,environment)
		  VALUES (?,?,?,?,?,?,?,?,NULLIF(?,''))
		  ON CONFLICT(account_id,device_id) DO UPDATE SET label=excluded.label,endpoint=excluded.endpoint,
		    auth=excluded.auth,p256dh=excluded.p256dh,provider=excluded.provider,environment=excluded.environment,
		    subscribed_at=CASE WHEN excluded.provider='web' AND provider=excluded.provider
		      AND endpoint=excluded.endpoint AND auth=excluded.auth AND p256dh=excluded.p256dh THEN subscribed_at
		      ELSE max(subscribed_at+1,excluded.subscribed_at) END RETURNING subscribed_at`,
			account, device.ID, device.Label, sub.Endpoint, sub.Auth, sub.P256DH, time.Now().UnixMilli(), device.Provider, device.Environment).Scan(&device.SubscribedAt)
	})
	return device, err
}

func (s *Store) PushSubscriptions(ctx context.Context, account int64) ([]PushSubscription, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT device_id,label,endpoint,auth,p256dh,subscribed_at,provider,coalesce(environment,'') FROM push_subscriptions
		WHERE account_id=? ORDER BY subscribed_at,device_id`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PushSubscription{}
	for rows.Next() {
		var sub PushSubscription
		if err := rows.Scan(&sub.ID, &sub.Label, &sub.Endpoint, &sub.Auth, &sub.P256DH, &sub.SubscribedAt, &sub.Provider, &sub.Environment); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}

func (s *Store) DeletePushSubscription(ctx context.Context, account int64, id string) error {
	_, err := s.write.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE account_id=? AND device_id=?", account, id)
	return err
}

func (s *Store) ExpirePushSubscription(ctx context.Context, account int64, sub PushSubscription) error {
	_, err := s.write.ExecContext(ctx, `DELETE FROM push_subscriptions
		WHERE account_id=? AND device_id=? AND endpoint=? AND auth=? AND p256dh=? AND subscribed_at=? AND provider=?`,
		account, sub.ID, sub.Endpoint, sub.Auth, sub.P256DH, sub.SubscribedAt, sub.Provider)
	return err
}

func (s *Store) PushPreferences(ctx context.Context, account int64) (PushPreferences, error) {
	var prefs PushPreferences
	err := s.read.QueryRowContext(ctx, `SELECT job_done,job_failed,dream_quota,dream_paused FROM push_preferences WHERE account_id=?`, account).
		Scan(&prefs.JobDone, &prefs.JobFailed, &prefs.DreamQuota, &prefs.DreamPaused)
	if errors.Is(err, sql.ErrNoRows) {
		return prefs, nil
	}
	return prefs, err
}

// AddPushUnread counts one more unseen finished-job notification and returns the total.
func (s *Store) AddPushUnread(ctx context.Context, account int64) (int, error) {
	var unread int
	err := s.write.QueryRowContext(ctx, `UPDATE push_preferences SET unread=unread+1 WHERE account_id=? RETURNING unread`, account).Scan(&unread)
	return unread, err
}

func (s *Store) ClearPushUnread(ctx context.Context, account int64) error {
	_, err := s.write.ExecContext(ctx, `UPDATE push_preferences SET unread=0 WHERE account_id=?`, account)
	return err
}

func (s *Store) SetPushPreferences(ctx context.Context, account int64, prefs PushPreferences) error {
	_, err := s.write.ExecContext(ctx, `INSERT INTO push_preferences(account_id,job_done,job_failed,dream_quota,dream_paused) VALUES (?,?,?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET job_done=excluded.job_done,job_failed=excluded.job_failed,
		dream_quota=excluded.dream_quota,dream_paused=excluded.dream_paused`, account, prefs.JobDone, prefs.JobFailed, prefs.DreamQuota, prefs.DreamPaused)
	return err
}
