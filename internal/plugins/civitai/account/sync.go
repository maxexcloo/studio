package account

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/saves"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

var (
	syncChanged = events.Of[struct{}]("civitai.sync.changed")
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

func (s *Service) syncStatus(ctx context.Context, account int64) (syncStatus, error) {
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

// Sync answers the account's link to Civitai.
func (s *Service) Sync(ctx context.Context, a accounts.Account, _ plugin.None) (syncStatus, error) {
	return s.syncStatus(ctx, a.ID)
}

type keyForm struct {
	Key string `json:"key"`
}

// Connect keeps the account's Civitai API key, once Civitai says whose it is, and syncs.
func (s *Service) Connect(ctx context.Context, a accounts.Account, in keyForm) (syncStatus, error) {
	key := strings.TrimSpace(in.Key)
	if key == "" || len(key) > maxKey {
		return syncStatus{}, plugin.ToolError{Message: "Enter a Civitai API key"}
	}
	client, err := remote.New(s.site.Client.Base.String(), key, 20*time.Second)
	if err != nil {
		return syncStatus{}, err
	}
	var me struct {
		Username string `json:"username"`
	}
	if err := client.JSON(ctx, "GET", "/me", nil, &me); err != nil {
		if upstream, ok := errors.AsType[*remote.Error](err); ok && (upstream.Status == 401 || upstream.Status == 403) {
			return syncStatus{}, plugin.ToolError{Message: "Civitai refused that key"}
		}
		slog.Warn("Studio could not check a Civitai API key", "error", err)
		return syncStatus{}, plugin.Refuse(502, "Civitai isn't answering")
	}
	if me.Username == "" {
		return syncStatus{}, plugin.Refuse(502, "Civitai isn't answering")
	}
	aead, err := s.site.Sealer()
	if err != nil {
		return syncStatus{}, err
	}
	sealed := aead.Seal(nil, nil, []byte(key), []byte(strconv.FormatInt(a.ID, 10)))
	// A sync under way holds the key and links read before this; it stops first.
	s.stopSync(a.ID)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// Another Civitai account's collections aren't this one's.
		var same bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM civitai_accounts WHERE account_id=? AND username=?)", a.ID, me.Username).Scan(&same); err != nil {
			return err
		}
		if !same {
			if err := forgetSynced(ctx, tx, a.ID); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO civitai_accounts(account_id,sealed,username) VALUES (?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET sealed=excluded.sealed,username=excluded.username,failed='',synced_at=0`, a.ID, sealed, me.Username)
		return err
	})
	if err != nil {
		return syncStatus{}, err
	}
	s.goTask(func() { s.syncAccount(s.Context, a.ID) })
	return syncStatus{Username: me.Username, Syncing: true}, nil
}

// Disconnect forgets the account's key and which collections its lists synced with; the lists and
// the collections stay as they are.
func (s *Service) Disconnect(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	s.stopSync(a.ID)
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_accounts WHERE account_id=?", a.ID); err != nil {
			return err
		}
		return forgetSynced(ctx, tx, a.ID)
	})
	if err != nil {
		return plugin.None{}, err
	}
	syncChanged.Publish(s.Publish, a.ID, struct{}{})
	return plugin.None{}, nil
}

// forgetSynced forgets which collections the account's lists synced with, and what they shared.
func forgetSynced(ctx context.Context, tx *sql.Tx, account int64) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_collections WHERE account_id=?", account); err != nil {
		return err
	}
	lists, err := saves.Lists(ctx, tx, account)
	if err != nil {
		return err
	}
	for _, list := range lists {
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_synced_items WHERE list_id=?", list); err != nil {
			return err
		}
	}
	return nil
}

// Key is the account's own Civitai key, empty when it has connected none.
func (s *Service) Key(ctx context.Context, account int64) (string, error) {
	var sealed []byte
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT sealed FROM civitai_accounts WHERE account_id=?", account).Scan(&sealed)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return s.unseal(account, sealed)
}

func (s *Service) unseal(account int64, sealed []byte) (string, error) {
	aead, err := s.site.Sealer()
	if err != nil {
		return "", err
	}
	key, err := aead.Open(nil, nil, sealed, []byte(strconv.FormatInt(account, 10)))
	return string(key), err
}

// SyncNow starts a sync for a connected account; the event says when it is done.
func (s *Service) SyncNow(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	status, err := s.syncStatus(ctx, a.ID)
	if err != nil {
		return plugin.None{}, err
	}
	if status.Username == "" {
		return plugin.None{}, plugin.ConflictError("Connect a Civitai account first")
	}
	s.goTask(func() { s.syncAccount(s.Context, a.ID) })
	return plugin.None{}, nil
}

// SyncHourly syncs every connected account five minutes after Studio starts and hourly after.
func (s *Service) SyncHourly(ctx context.Context) {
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
			accounts, err = database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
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
func (s *Service) stopSync(account int64) {
	if held, running := s.syncing.Load(account); running {
		run := held.(*syncRun)
		run.cancel()
		<-run.done
	}
}

// syncAccount syncs an account's lists with its Civitai collections, one sync at a time, and
// records how it went. One asked for during a sync runs once after it.
func (s *Service) syncAccount(ctx context.Context, account int64) {
	run := &syncRun{done: make(chan struct{})}
	within, cancel := context.WithCancel(ctx)
	run.cancel = cancel
	defer cancel()
	if held, running := s.syncing.LoadOrStore(account, run); running {
		held.(*syncRun).again.Store(true)
		return
	}
	syncChanged.Publish(s.Publish, account, struct{}{})
	changed, err := s.syncLists(within, account)
	failed, stopped := "", false
	upstream, _ := errors.AsType[*remote.Error](err)
	switch {
	case err == nil:
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, errReconnected), within.Err() != nil:
		// Disconnected, connected anew or stopped meanwhile: how it went is no longer this account's.
		stopped = true
	case upstream != nil && (upstream.Status == 401 || upstream.Status == 403):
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
		saves.BookmarksChanged.Publish(s.Publish, account, struct{}{})
	}
	syncChanged.Publish(s.Publish, account, struct{}{})
	if run.again.Load() && within.Err() == nil {
		s.syncAccount(ctx, account)
	}
}

// syncWrite changes Studio's side for a sync, unless the account's key is no longer the one the
// sync began with.
func (s *Service) syncWrite(ctx context.Context, account int64, sealed []byte, change func(tx *sql.Tx) error) error {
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
func (s *Service) syncLists(ctx context.Context, account int64) (changed bool, err error) {
	var sealed []byte
	var syncedAt int64
	var links []link
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT sealed,synced_at FROM civitai_accounts WHERE account_id=?", account).Scan(&sealed, &syncedAt); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT collection_id,coalesce(list_id,0),kind,name FROM civitai_collections WHERE account_id=?", account)
		if err != nil {
			return err
		}
		links, err = database.Collect(rows, func(rows *sql.Rows) (l link, err error) {
			return l, rows.Scan(&l.collection, &l.list, &l.kind, &l.name)
		})
		return err
	})
	if err != nil {
		return false, err
	}
	key, err := s.unseal(account, sealed)
	if err != nil {
		return false, err
	}
	calls, err := s.site.Procedures(key)
	if err != nil {
		return false, err
	}
	civitai := collections{calls}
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
func (s *Service) unlink(ctx context.Context, p pass, l link) error {
	account := p.account
	return s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_collections WHERE account_id=? AND collection_id=?", account, l.collection); err != nil {
			return err
		}
		if l.list < 1 {
			return nil
		}
		// On a first sync the list keeps its items, which go to a new collection.
		if !p.first {
			shared, err := syncedItems(ctx, tx, l.list, l.kind)
			if err != nil {
				return err
			}
			var leave []int64
			for id, refused := range shared {
				if !refused {
					leave = append(leave, id)
				}
			}
			if err := saves.Unlist(ctx, tx, l.list, l.kind, leave); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_synced_items WHERE list_id=? AND kind=?", l.list, l.kind); err != nil {
			return err
		}
		var syncs bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM civitai_collections WHERE list_id=?)", l.list).Scan(&syncs); err != nil || syncs {
			return err
		}
		return saves.DeleteEmptyList(ctx, tx, account, l.list)
	})
}

// syncedItems are the items of a kind a list and its collection last shared, and whether Civitai refused each.
func syncedItems(ctx context.Context, tx *sql.Tx, list int64, kind string) (map[int64]bool, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id,refused FROM civitai_synced_items WHERE list_id=? AND kind=?", list, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := map[int64]bool{}
	for rows.Next() {
		var id int64
		var refused bool
		if err := rows.Scan(&id, &refused); err != nil {
			return nil, err
		}
		items[id] = refused
	}
	return items, rows.Err()
}

// adopt links a collection Studio hasn't met to the list of its name that has none of its kind
// yet, making the list when there is none. Its list is 0 when the account has no room for one.
func (s *Service) adopt(ctx context.Context, p pass, item collection, kind string) (link, error) {
	account := p.account
	l := link{collection: item.ID, kind: kind, name: item.Name}
	err := s.syncWrite(ctx, account, p.sealed, func(tx *sql.Tx) error {
		// A second collection of a name and kind gets a list of its own.
		for n := 1; n <= saves.MaxLists; n++ {
			name := item.Name
			if n > 1 {
				name += " " + strconv.Itoa(n)
			}
			list, err := saves.NamedList(ctx, tx, account, name, maxCollectionName)
			if l.list = list; err != nil || list == 0 {
				return err
			}
			var taken bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM civitai_collections WHERE list_id=? AND kind=?)", list, kind).Scan(&taken); err != nil {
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
func (s *Service) publish(ctx context.Context, p pass, civitai collections) ([]link, error) {
	account := p.account
	var missing, made []link
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		listed, err := saves.ListedKinds(ctx, tx, account)
		if err != nil {
			return err
		}
		missing = nil
		for _, each := range listed {
			var linked bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM civitai_collections WHERE list_id=? AND kind=?)", each.List, each.Kind).Scan(&linked); err != nil {
				return err
			}
			if !linked {
				missing = append(missing, link{list: each.List, kind: each.Kind, name: each.Name})
			}
		}
		return nil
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
			err := saves.OwnList(ctx, tx, account, l.list)
			if errors.Is(err, sql.ErrNoRows) {
				// The list was deleted meanwhile.
				return nil
			}
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, "INSERT INTO civitai_collections(account_id,collection_id,kind,list_id,name) VALUES (?,?,?,?,?)",
				account, l.collection, l.kind, l.list, l.name)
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
func (s *Service) syncList(ctx context.Context, p pass, civitai collections, l link, item collection) (changed bool, err error) {
	account := p.account
	there, err := civitai.items(ctx, l.collection, l.kind)
	if err != nil {
		return false, err
	}
	here, both, declined := map[int64]bool{}, map[int64]bool{}, map[int64]bool{}
	name := ""
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if name, err = saves.ListName(ctx, tx, account, l.list); err != nil {
			return err
		}
		items, err := saves.ListItems(ctx, tx, l.list, l.kind)
		if err != nil {
			return err
		}
		for _, id := range items {
			here[id] = true
		}
		shared, err := syncedItems(ctx, tx, l.list, l.kind)
		for id, refused := range shared {
			if refused {
				declined[id] = true
			} else if !p.first {
				both[id] = true
			}
		}
		return err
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
		if err := saves.OwnList(ctx, tx, account, l.list); err != nil {
			return err
		}
		if rename != "" {
			// A name another list has stays with it.
			if err := saves.TakeName(ctx, tx, account, l.list, rename); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE civitai_collections SET name=? WHERE account_id=? AND collection_id=?", l.name, account, l.collection); err != nil {
			return err
		}
		if err := saves.ListAll(ctx, tx, account, l.list, l.kind, arrive, time.Now().UnixMilli()); err != nil {
			return err
		}
		if err := saves.Unlist(ctx, tx, l.list, l.kind, leave); err != nil {
			return err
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
