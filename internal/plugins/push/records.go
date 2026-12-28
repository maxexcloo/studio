package push

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type Device struct {
	ID           string `json:"id"`
	Label        string `json:"label"`
	SubscribedAt int64  `json:"subscribedAt"`
}

type Subscription struct {
	Device
	Endpoint string `json:"-"`
	Auth     string `json:"-"`
	P256DH   string `json:"-"`
	// Session is the token hash of the session that turned it on, which takes it along when it ends;
	// empty in single-user mode.
	Session string `json:"-"`
	// Environment is where Apple reaches the native app, whose Endpoint is its device token; empty for
	// a browser.
	Environment string `json:"-"`
}

type Preferences struct {
	ChatReply   bool `json:"chatReply"`
	JobDone     bool `json:"jobDone"`
	JobFailed   bool `json:"jobFailed"`
	DreamQuota  bool `json:"dreamQuota"`
	DreamPaused bool `json:"dreamPaused"`
}

// defaultPreferences are an account's that never chose: it hears about nothing until it does.
var defaultPreferences = Preferences{}

var ErrEndpointConflict error = plugin.ConflictError("This push destination is already registered")

// records are Push's rows: each account's devices, what it hears about and its unseen count.
type records struct{ db *store.Store }

func (r records) save(ctx context.Context, account int64, sub Subscription) (Device, error) {
	device := sub.Device
	err := r.db.Write(ctx, func(tx *sql.Tx) error {
		var owner int64
		var id, auth, key string
		err := tx.QueryRowContext(ctx, "SELECT account_id,device_id,auth,p256dh FROM push_subscriptions WHERE endpoint=?", sub.Endpoint).Scan(&owner, &id, &auth, &key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil && (owner != account || id != device.ID) {
			if auth != sub.Auth || key != sub.P256DH {
				return ErrEndpointConflict
			}
			if _, err = tx.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE endpoint=?", sub.Endpoint); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO push_subscriptions(account_id,device_id,label,endpoint,auth,p256dh,subscribed_at,session,environment)
		  VALUES (?,?,?,?,?,?,?,nullif(?,''),nullif(?,''))
		  ON CONFLICT(account_id,device_id) DO UPDATE SET label=excluded.label,endpoint=excluded.endpoint,
		    auth=excluded.auth,p256dh=excluded.p256dh,session=excluded.session,environment=excluded.environment,
		    subscribed_at=CASE WHEN endpoint=excluded.endpoint AND auth=excluded.auth AND p256dh=excluded.p256dh THEN subscribed_at
		      ELSE max(subscribed_at+1,excluded.subscribed_at) END RETURNING subscribed_at`,
			account, device.ID, device.Label, sub.Endpoint, sub.Auth, sub.P256DH, time.Now().UnixMilli(), sub.Session, sub.Environment).Scan(&device.SubscribedAt)
	})
	return device, err
}

func (r records) list(ctx context.Context, account int64) (subs []Subscription, err error) {
	err = r.db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT device_id,label,endpoint,auth,p256dh,subscribed_at,coalesce(environment,'') FROM push_subscriptions
			WHERE account_id=? ORDER BY subscribed_at,device_id`, account)
		if err != nil {
			return err
		}
		subs, err = store.Collect(rows, func(rows *sql.Rows) (Subscription, error) {
			var sub Subscription
			err := rows.Scan(&sub.ID, &sub.Label, &sub.Endpoint, &sub.Auth, &sub.P256DH, &sub.SubscribedAt, &sub.Environment)
			return sub, err
		})
		return err
	})
	return subs, err
}

func (r records) exec(ctx context.Context, query string, args ...any) error {
	return r.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	})
}

func (r records) delete(ctx context.Context, account int64, id string) error {
	return r.exec(ctx, "DELETE FROM push_subscriptions WHERE account_id=? AND device_id=?", account, id)
}

func (r records) expire(ctx context.Context, account int64, sub Subscription) error {
	return r.exec(ctx, `DELETE FROM push_subscriptions
		WHERE account_id=? AND device_id=? AND endpoint=? AND auth=? AND p256dh=? AND subscribed_at=?`,
		account, sub.ID, sub.Endpoint, sub.Auth, sub.P256DH, sub.SubscribedAt)
}

func (r records) preferences(ctx context.Context, account int64) (Preferences, error) {
	prefs := defaultPreferences
	err := r.db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT chat_reply,job_done,job_failed,dream_quota,dream_paused FROM push_preferences WHERE account_id=?`, account).
			Scan(&prefs.ChatReply, &prefs.JobDone, &prefs.JobFailed, &prefs.DreamQuota, &prefs.DreamPaused)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return prefs, nil
	}
	return prefs, err
}

// addUnread counts one more unseen finished-job notification and returns the total.
func (r records) addUnread(ctx context.Context, account int64) (unread int, err error) {
	err = r.db.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE push_preferences SET unread=unread+1 WHERE account_id=? RETURNING unread`, account).Scan(&unread)
	})
	return unread, err
}

func (r records) clearUnread(ctx context.Context, account int64) error {
	return r.exec(ctx, `UPDATE push_preferences SET unread=0 WHERE account_id=?`, account)
}

func (r records) setPreferences(ctx context.Context, account int64, prefs Preferences) error {
	return r.exec(ctx, `INSERT INTO push_preferences(account_id,chat_reply,job_done,job_failed,dream_quota,dream_paused) VALUES (?,?,?,?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET chat_reply=excluded.chat_reply,job_done=excluded.job_done,job_failed=excluded.job_failed,
		dream_quota=excluded.dream_quota,dream_paused=excluded.dream_paused`, account, prefs.ChatReply, prefs.JobDone, prefs.JobFailed, prefs.DreamQuota, prefs.DreamPaused)
}
