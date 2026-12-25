package civitai

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	maxKey            = 200
	maxCollectionName = 30
)

// syncStatus is an account's link to its Civitai account; Username is empty without one.
type syncStatus struct {
	Username string `json:"username,omitempty"`
	SyncedAt int64  `json:"syncedAt,omitempty"`
	Syncing  bool   `json:"syncing"`
	// Failed says why the last sync stopped, empty when it finished.
	Failed string `json:"failed,omitempty"`
}

// sealer encrypts stored API keys with a key Studio keeps in its data directory.
func (s *service) sealer() (cipher.AEAD, error) {
	s.sealerMu.Lock()
	defer s.sealerMu.Unlock()
	if s.sealerAEAD != nil {
		return s.sealerAEAD, nil
	}
	path := filepath.Join(s.DataDir, "studio-civitai.key")
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key, err = newSealKey(s.DataDir, path)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("invalid Studio Civitai key file")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	s.sealerAEAD = aead
	return aead, nil
}

// newSealKey writes a key file whole, and reads back whichever a request made first.
func newSealKey(dir, path string) ([]byte, error) {
	tmp, err := os.CreateTemp(dir, ".studio-civitai-")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	key := make([]byte, 32)
	rand.Read(key)
	_, err = tmp.Write(key)
	if err = errors.Join(err, tmp.Sync(), tmp.Close()); err != nil {
		return nil, err
	}
	if err = os.Link(tmp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	return os.ReadFile(path)
}

func (s *service) syncStatus(ctx context.Context, account int64) (syncStatus, error) {
	status := syncStatus{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT username,synced_at,failed FROM civitai_accounts WHERE account_id=?", account).
			Scan(&status.Username, &status.SyncedAt, &status.Failed)
	})
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	_, status.Syncing = s.syncing.Load(account)
	return status, err
}

// sync answers the account's link to Civitai.
func (s *service) sync(w http.ResponseWriter, r *http.Request, a store.Account) {
	status, err := s.syncStatus(r.Context(), a.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, status)
}

// connect keeps the account's Civitai API key, once Civitai says whose it is, and syncs.
func (s *service) connect(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		Key string `json:"key"`
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	key := strings.TrimSpace(input.Key)
	if key == "" || len(key) > maxKey {
		plugin.Problem(w, 400, "Enter a Civitai API key")
		return
	}
	ctx := r.Context()
	client, err := remote.New(s.client.Base.String(), key, 20*time.Second)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	var me struct {
		Username string `json:"username"`
	}
	if err := client.JSON(ctx, "GET", "/me", nil, &me); err != nil {
		var upstream *remote.Error
		if errors.As(err, &upstream) && (upstream.Status == 401 || upstream.Status == 403) {
			plugin.Problem(w, 400, "Civitai refused that key")
			return
		}
		slog.Warn("Studio could not check a Civitai API key", "error", err)
		plugin.Problem(w, 502, "Civitai isn't answering")
		return
	}
	if me.Username == "" {
		plugin.Problem(w, 502, "Civitai isn't answering")
		return
	}
	aead, err := s.sealer()
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	sealed := aead.Seal(nil, nil, []byte(key), []byte(strconv.FormatInt(a.ID, 10)))
	// A sync under way holds the key and links read before this; it stops first.
	s.stopSync(a.ID)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// Another Civitai account's collections aren't this one's.
		if _, err := tx.ExecContext(ctx, `DELETE FROM civitai_collections WHERE account_id=?1
			AND NOT EXISTS (SELECT 1 FROM civitai_accounts WHERE account_id=?1 AND username=?2)`, a.ID, me.Username); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM civitai_synced_items WHERE list_id IN (SELECT id FROM civitai_lists WHERE account_id=?1)
			AND NOT EXISTS (SELECT 1 FROM civitai_accounts WHERE account_id=?1 AND username=?2)`, a.ID, me.Username); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO civitai_accounts(account_id,sealed,username) VALUES (?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET sealed=excluded.sealed,username=excluded.username,failed='',synced_at=0`, a.ID, sealed, me.Username)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.wg.Go(func() { s.syncAccount(s.Context, a.ID) })
	plugin.JSON(w, 200, syncStatus{Username: me.Username, Syncing: true})
}

// disconnect forgets the account's key and which collections its lists synced with; the lists and
// the collections stay as they are.
func (s *service) disconnect(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	s.stopSync(a.ID)
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, statement := range []string{
			"DELETE FROM civitai_accounts WHERE account_id=?",
			"DELETE FROM civitai_collections WHERE account_id=?",
			"DELETE FROM civitai_synced_items WHERE list_id IN (SELECT id FROM civitai_lists WHERE account_id=?)",
		} {
			if _, err := tx.ExecContext(ctx, statement, a.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "sync.changed", struct{}{})
	w.WriteHeader(204)
}

// syncNow starts a sync for a connected account; the event says when it is done.
func (s *service) syncNow(w http.ResponseWriter, r *http.Request, a store.Account) {
	status, err := s.syncStatus(r.Context(), a.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	if status.Username == "" {
		plugin.Problem(w, 409, "Connect a Civitai account first")
		return
	}
	s.wg.Go(func() { s.syncAccount(s.Context, a.ID) })
	w.WriteHeader(202)
}

// syncHourly syncs every connected account five minutes after Studio starts and hourly after.
func (s *service) syncHourly(ctx context.Context) {
	timer := time.NewTimer(5 * time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		var accounts []int64
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT account_id FROM civitai_accounts ORDER BY account_id")
			if err != nil {
				return err
			}
			accounts, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
			return err
		})
		if err != nil {
			slog.Warn("Studio could not list the accounts that sync with Civitai", "error", err)
		}
		for _, account := range accounts {
			s.syncAccount(ctx, account)
		}
		timer.Reset(time.Hour)
	}
}

// syncRun is an account's sync under way.
type syncRun struct {
	cancel context.CancelFunc
	done   chan struct{}
	// again is set by a sync asked for meanwhile, which follows this one.
	again atomic.Bool
}

// errReconnected ends a sync whose account was connected anew or disconnected since it began.
var errReconnected = errors.New("the account's Civitai key changed during the sync")

// stopSync ends the account's sync under way and waits for it to leave.
func (s *service) stopSync(account int64) {
	if held, running := s.syncing.Load(account); running {
		run := held.(*syncRun)
		run.cancel()
		<-run.done
	}
}

// syncAccount syncs an account's lists with its Civitai collections, one sync at a time, and
// records how it went. One asked for during a sync runs once after it.
func (s *service) syncAccount(ctx context.Context, account int64) {
	run := &syncRun{done: make(chan struct{})}
	within, cancel := context.WithCancel(ctx)
	run.cancel = cancel
	defer cancel()
	if held, running := s.syncing.LoadOrStore(account, run); running {
		held.(*syncRun).again.Store(true)
		return
	}
	s.Publish(account, "sync.changed", struct{}{})
	changed, err := s.syncLists(within, account)
	failed, stopped := "", false
	var upstream *remote.Error
	switch {
	case err == nil:
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, errReconnected), within.Err() != nil:
		// Disconnected, connected anew or stopped meanwhile: how it went is no longer this account's.
		stopped = true
	case errors.As(err, &upstream) && (upstream.Status == 401 || upstream.Status == 403):
		failed = "Civitai refused the key"
	default:
		failed = "Civitai isn't answering"
		slog.Warn("Studio could not sync an account's lists with Civitai", "account", account, "error", err)
	}
	if !stopped {
		write := context.WithoutCancel(ctx)
		if err := s.Store.Write(write, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(write, "UPDATE civitai_accounts SET failed=?1,synced_at=CASE WHEN ?1='' THEN ?2 ELSE synced_at END WHERE account_id=?3",
				failed, time.Now().UnixMilli(), account)
			return err
		}); err != nil {
			slog.Warn("Studio could not record a Civitai sync", "account", account, "error", err)
		}
	}
	s.syncing.Delete(account)
	close(run.done)
	if changed {
		s.Publish(account, "bookmark.changed", struct{}{})
	}
	s.Publish(account, "sync.changed", struct{}{})
	if run.again.Load() && within.Err() == nil {
		s.syncAccount(ctx, account)
	}
}

// syncWrite changes Studio's side for a sync, unless the account's key is no longer the one the
// sync began with.
func (s *service) syncWrite(ctx context.Context, account int64, sealed []byte, change func(tx *sql.Tx) error) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		var same bool
		err := tx.QueryRowContext(ctx, "SELECT 1 FROM civitai_accounts WHERE account_id=? AND sealed=?", account, sealed).Scan(&same)
		if errors.Is(err, sql.ErrNoRows) {
			return errReconnected
		}
		if err != nil {
			return err
		}
		return change(tx)
	})
}

// pass is one sync of an account: the sealed key it began with, and whether it is the first since
// the account connected.
type pass struct {
	account int64
	sealed  []byte
	first   bool
}

// link is a collection a list syncs with; list is 0 once its list was deleted in Studio.
type link struct {
	collection, list int64
	kind, name       string
}

// syncLists brings an account's lists and its Civitai collections into line and reports whether
// Studio's side changed. Additions on either side merge; an item removed on one side leaves the
// other; a rename follows, Civitai's winning when both changed.
func (s *service) syncLists(ctx context.Context, account int64) (changed bool, err error) {
	var sealed []byte
	var syncedAt int64
	var links []link
	lists := map[int64]string{}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT sealed,synced_at FROM civitai_accounts WHERE account_id=?", account).Scan(&sealed, &syncedAt); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT collection_id,coalesce(list_id,0),kind,name FROM civitai_collections WHERE account_id=?", account)
		if err != nil {
			return err
		}
		links, err = store.Collect(rows, func(rows *sql.Rows) (l link, err error) {
			return l, rows.Scan(&l.collection, &l.list, &l.kind, &l.name)
		})
		if err != nil {
			return err
		}
		rows, err = tx.QueryContext(ctx, "SELECT id,name FROM civitai_lists WHERE account_id=?", account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var name string
			if err := rows.Scan(&id, &name); err != nil {
				return err
			}
			lists[id] = name
		}
		return rows.Err()
	})
	if err != nil {
		return false, err
	}
	aead, err := s.sealer()
	if err != nil {
		return false, err
	}
	key, err := aead.Open(nil, nil, sealed, []byte(strconv.FormatInt(account, 10)))
	if err != nil {
		return false, err
	}
	civitai, err := s.collections(string(key))
	if err != nil {
		return false, err
	}
	// A connection's first sync only merges: what Civitai doesn't list wasn't removed there, as
	// nothing has been compared with this connection yet.
	p := pass{account: account, sealed: sealed, first: syncedAt == 0}
	all, err := civitai.all(ctx)
	if err != nil {
		return false, err
	}
	// The account's own plain collections of models or of images and videos sync; contests,
	// other people's and the rest stay out.
	plain, present := map[int64]collection{}, map[int64]bool{}
	for _, item := range all {
		present[item.ID] = true
		if item.IsOwner && item.Mode == nil && (item.Type == "Model" || item.Type == "Image") {
			plain[item.ID] = item
		}
	}
	linked := map[int64]bool{}
	for _, l := range links {
		linked[l.collection] = true
		// A collection deleted on Civitai takes its items out of its list.
		if !present[l.collection] {
			if err := s.unlink(ctx, p, l); err != nil {
				return changed, err
			}
			changed = changed || (l.list > 0 && !p.first)
		}
	}
	// A collection Studio hasn't met joins the list of its name, or becomes one.
	for _, item := range all {
		if _, syncs := plain[item.ID]; !syncs || linked[item.ID] || item.ArchivedAt != nil {
			continue
		}
		kind := "model"
		if item.Type == "Image" {
			kind = "media"
		}
		l, err := s.adopt(ctx, p, item, kind)
		if err != nil {
			return changed, err
		}
		if l.list > 0 {
			links, changed = append(links, l), true
		}
	}
	// A list's items of a kind without a collection get one.
	made, err := s.publish(ctx, p, civitai)
	if err != nil {
		return changed, err
	}
	for _, l := range made {
		plain[l.collection] = collection{ID: l.collection, Name: l.name, Type: collectionTypes[l.kind]}
	}
	for _, l := range append(links, made...) {
		item, there := plain[l.collection]
		if l.list < 1 || !there || item.ArchivedAt != nil {
			continue
		}
		moved, err := s.syncList(ctx, p, civitai, l, item)
		changed = changed || moved
		if err != nil {
			return changed, err
		}
	}
	return changed, nil
}

// unlink forgets a collection Civitai no longer has: the items its list shared with it leave the
// list, which goes too when that empties it.
func (s *service) unlink(ctx context.Context, p pass, l link) error {
	account := p.account
	return s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_collections WHERE account_id=? AND collection_id=?", account, l.collection); err != nil {
			return err
		}
		if l.list < 1 {
			return nil
		}
		statements := []string{
			`DELETE FROM civitai_list_items WHERE list_id=?1 AND kind=?2
				AND id IN (SELECT id FROM civitai_synced_items WHERE list_id=?1 AND kind=?2 AND refused=0)`,
			"DELETE FROM civitai_synced_items WHERE list_id=?1 AND kind=?2",
		}
		if p.first {
			// The list keeps its items, which go to a new collection.
			statements = statements[1:]
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(ctx, statement, l.list, l.kind); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM civitai_lists WHERE id=?1 AND account_id=?2
			AND NOT EXISTS (SELECT 1 FROM civitai_list_items WHERE list_id=?1)
			AND NOT EXISTS (SELECT 1 FROM civitai_collections WHERE list_id=?1)`, l.list, account)
		return err
	})
}

// adopt links a collection Studio hasn't met to the list of its name that has none of its kind
// yet, making the list when there is none. Its list is 0 when the account has no room for one.
func (s *service) adopt(ctx context.Context, p pass, item collection, kind string) (link, error) {
	account := p.account
	l := link{collection: item.ID, kind: kind, name: item.Name}
	err := s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
		// A second collection of a name and kind gets a list of its own.
		for n := 1; n <= maxLists; n++ {
			name := item.Name
			if n > 1 {
				name += " " + strconv.Itoa(n)
			}
			var taken bool
			err := tx.QueryRowContext(ctx, `SELECT id,EXISTS (SELECT 1 FROM civitai_collections c WHERE c.list_id=l.id AND c.kind=?3)
				FROM civitai_lists l WHERE account_id=?1 AND (name=?2 OR substr(name,1,?4)=?2)`, account, name, kind, maxCollectionName).Scan(&l.list, &taken)
			if errors.Is(err, sql.ErrNoRows) {
				var count int
				if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_lists WHERE account_id=?", account).Scan(&count); err != nil {
					return err
				}
				if count >= maxLists {
					l.list = 0
					return nil
				}
				err = tx.QueryRowContext(ctx, "INSERT INTO civitai_lists(account_id,name) VALUES (?,?) RETURNING id", account, name).Scan(&l.list)
			}
			if err != nil {
				return err
			}
			if !taken {
				_, err := tx.ExecContext(ctx, "INSERT INTO civitai_collections(account_id,collection_id,kind,list_id,name) VALUES (?,?,?,?,?)",
					account, item.ID, kind, l.list, item.Name)
				return err
			}
		}
		l.list = 0
		return nil
	})
	return l, err
}

// publish makes a Civitai collection for each kind of item a list holds without one, under the
// list's name as far as Civitai's names go.
func (s *service) publish(ctx context.Context, p pass, civitai collections) ([]link, error) {
	account := p.account
	var missing, made []link
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT l.id,i.kind,l.name FROM civitai_lists l JOIN civitai_list_items i ON i.list_id=l.id
			WHERE l.account_id=? AND NOT EXISTS (SELECT 1 FROM civitai_collections c WHERE c.list_id=l.id AND c.kind=i.kind)
			ORDER BY l.id,i.kind`, account)
		if err != nil {
			return err
		}
		missing, err = store.Collect(rows, func(rows *sql.Rows) (l link, err error) { return l, rows.Scan(&l.list, &l.kind, &l.name) })
		return err
	})
	for _, l := range missing {
		if err != nil {
			break
		}
		l.name = collectionName(l.name)
		if l.collection, err = civitai.create(ctx, l.name, l.kind); err != nil {
			break
		}
		err = s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO civitai_collections(account_id,collection_id,kind,list_id,name)
				SELECT ?1,?2,?3,id,?5 FROM civitai_lists WHERE id=?4`, account, l.collection, l.kind, l.list, l.name)
			return err
		})
		made = append(made, l)
	}
	return made, err
}

// collectionName is a list's name as Civitai takes it, which stops at 30 characters.
func collectionName(name string) string {
	if runes := []rune(name); len(runes) > maxCollectionName {
		return strings.TrimSpace(string(runes[:maxCollectionName]))
	}
	return name
}

// syncList brings one list's items of a kind and its collection into line, and their names, and
// reports whether the list changed.
func (s *service) syncList(ctx context.Context, p pass, civitai collections, l link, item collection) (changed bool, err error) {
	account := p.account
	there, err := civitai.items(ctx, l.collection, l.kind)
	if err != nil {
		return false, err
	}
	here, both, declined := map[int64]bool{}, map[int64]bool{}, map[int64]bool{}
	name := ""
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT name FROM civitai_lists WHERE id=? AND account_id=?", l.list, account).Scan(&name); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id,0,0 FROM civitai_list_items WHERE list_id=?1 AND kind=?2
			UNION ALL SELECT id,1,refused FROM civitai_synced_items WHERE list_id=?1 AND kind=?2`, l.list, l.kind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var synced, refused bool
			if err := rows.Scan(&id, &synced, &refused); err != nil {
				return err
			}
			switch {
			case refused:
				declined[id] = true
			case synced && p.first:
			case synced:
				both[id] = true
			default:
				here[id] = true
			}
		}
		return rows.Err()
	})
	if errors.Is(err, sql.ErrNoRows) {
		// The list was deleted meanwhile.
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var arrive, leave, send, withdraw []int64
	for id := range there {
		switch {
		case here[id]:
		case both[id]:
			withdraw = append(withdraw, id)
		default:
			arrive = append(arrive, id)
		}
	}
	for id := range here {
		switch {
		case there[id] || declined[id]:
		case both[id]:
			leave = append(leave, id)
		default:
			send = append(send, id)
		}
	}
	for _, ids := range [][]int64{arrive, leave, send, withdraw} {
		slices.Sort(ids)
	}
	// The name Civitai changed wins; otherwise the list's own goes to Civitai.
	rename, wanted := "", collectionName(name)
	switch {
	case item.Name != l.name:
		rename, l.name = item.Name, item.Name
	case !strings.EqualFold(wanted, item.Name):
		if err := civitai.rename(ctx, item, wanted); err != nil {
			return false, err
		}
		l.name = wanted
	}
	if err := civitai.remove(ctx, l.collection, withdraw); err != nil {
		return false, err
	}
	for _, id := range withdraw {
		delete(there, id)
	}
	refusals, err := civitai.add(ctx, l.collection, l.kind, send)
	if err != nil {
		return false, err
	}
	for _, id := range send {
		if !refusals[id] {
			there[id] = true
		}
	}
	for id := range declined {
		// An item Civitai wouldn't take stays in the list, and isn't offered again.
		if here[id] && !there[id] {
			refusals[id] = true
		}
	}
	err = s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
		if err := ownList(ctx, tx, account, l.list); err != nil {
			return err
		}
		if rename != "" {
			// A name another list has stays with it.
			if _, err := tx.ExecContext(ctx, `UPDATE civitai_lists SET name=?1 WHERE id=?2
				AND NOT EXISTS (SELECT 1 FROM civitai_lists WHERE account_id=?3 AND name=?1 AND id<>?2)`, rename, l.list, account); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE civitai_collections SET name=? WHERE account_id=? AND collection_id=?", l.name, account, l.collection); err != nil {
			return err
		}
		now := time.Now().UnixMilli()
		for i, id := range arrive {
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_bookmarks(account_id,kind,id,saved_at) VALUES (?,?,?,?)",
				account, l.kind, id, now-int64(i)); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO civitai_list_items VALUES (?,?,?,?)", l.list, account, l.kind, id); err != nil {
				return err
			}
		}
		for _, id := range leave {
			if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_list_items WHERE list_id=? AND kind=? AND id=?", l.list, l.kind, id); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_synced_items WHERE list_id=? AND kind=?", l.list, l.kind); err != nil {
			return err
		}
		for _, held := range []map[int64]bool{there, refusals} {
			for id := range held {
				if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO civitai_synced_items VALUES (?,?,?,?)", l.list, l.kind, id, !there[id]); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return len(arrive) > 0 || len(leave) > 0 || rename != "", err
}
