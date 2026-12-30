package plugin

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Hidden is something an account hid from an outside source's listings: an item, the person who
// posted it, its model or its place, by kind and key, with a name and picture for its Hidden list.
type Hidden struct {
	Kind      string `json:"kind"`
	Key       string `json:"key"`
	Name      string `json:"name"`
	Thumbnail string `json:"thumbnail,omitempty"`
	HiddenAt  int64  `json:"hiddenAt"`
}

// Hide names what is hidden; an item's prompt teaches Taste what to suggest leaving out.
type Hide struct {
	Name      string `json:"name"`
	Thumbnail string `json:"thumbnail,omitempty"`
	Prompt    string `json:"prompt,omitempty"`
}

// HideChange is what a hide or unhide changed, which its plugin publishes.
type HideChange struct {
	Action string `json:"action"`
	Kind   string `json:"kind"`
	Key    string `json:"key"`
}

// Hides keeps what accounts hid from Source (civitai, reddit) in its plugin's Table. Kinds are what
// can be hidden, the first the items themselves, which alone teach Taste.
type Hides struct {
	Services
	Source, Table string
	Kinds         []string
	// Changed publishes a hide or unhide as the plugin's own event.
	Changed func(account int64, change HideChange)
}

// HideKey names what an account hides.
type HideKey struct {
	Kind string `json:"-" path:"kind"`
	Key  string `json:"-" path:"key"`
}

type HideForm struct {
	HideKey
	Hide
}

type HiddenList struct {
	Items []Hidden `json:"items"`
}

// Listing answers what the account hid from Source's listings, newest first.
func (h Hides) Listing(ctx context.Context, a accounts.Account, _ None) (HiddenList, error) {
	var list HiddenList
	err := h.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind,key,name,thumbnail,hidden_at FROM "+h.Table+
			" WHERE account_id=? ORDER BY hidden_at DESC,kind,key", a.ID)
		if err != nil {
			return err
		}
		list.Items, err = database.Collect(rows, func(rows *sql.Rows) (v Hidden, err error) {
			return v, rows.Scan(&v.Kind, &v.Key, &v.Name, &v.Thumbnail, &v.HiddenAt)
		})
		return err
	})
	return list, err
}

// Hide hides something, naming it.
func (h Hides) Hide(ctx context.Context, a accounts.Account, in HideForm) (HiddenList, error) {
	return h.change(ctx, a, in.HideKey, &in.Hide)
}

func (h Hides) Unhide(ctx context.Context, a accounts.Account, in HideKey) (HiddenList, error) {
	return h.change(ctx, a, in, nil)
}

// change hides what in names, or with no hide unhides it. Unhiding an item takes back what hiding
// it taught.
func (h Hides) change(ctx context.Context, a accounts.Account, in HideKey, hide *Hide) (HiddenList, error) {
	kind, key := in.Kind, in.Key
	change := HideChange{Action: "unhidden", Kind: kind, Key: key}
	if hide != nil {
		change.Action = "hidden"
		hide.Name = strings.TrimSpace(hide.Name)
	}
	if !slices.Contains(h.Kinds, kind) || key == "" || len(key) > 200 ||
		(hide != nil && (hide.Name == "" || len(hide.Name) > 300 || len(hide.Thumbnail) > 2000)) {
		return HiddenList{}, InputError("Name what to hide")
	}
	taught := kind == h.Kinds[0] && h.On("taste")
	from := judgedSource(h.Source, kind, key)
	err := h.Store.Write(ctx, func(tx *sql.Tx) error {
		if hide == nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM "+h.Table+" WHERE account_id=? AND kind=? AND key=?", a.ID, kind, key); err != nil || !taught {
				return err
			}
			return h.Taste().Unjudged(ctx, tx, a.ID, from)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO "+h.Table+"(account_id,kind,key,name,thumbnail,hidden_at) VALUES (?,?,?,?,?,?)"+
			" ON CONFLICT DO UPDATE SET name=excluded.name,thumbnail=excluded.thumbnail",
			a.ID, kind, key, hide.Name, hide.Thumbnail, time.Now().UnixMilli()); err != nil || !taught || hide.Prompt == "" {
			return err
		}
		return h.Taste().Judged(ctx, tx, a.ID, from, hide.Prompt, false)
	})
	if err != nil {
		return HiddenList{}, err
	}
	h.Changed(a.ID, change)
	if hide != nil && kind == h.Kinds[0] {
		SavesChanged.Publish(h.Publish, a.ID, Saves{Site: h.Source, Items: []Save{{Key: key}}, Removed: true})
	}
	if taught && (hide == nil || hide.Prompt != "") {
		TasteChanged.Publish(h.Publish, a.ID, TasteChange{Action: "asks"})
	}
	return h.Listing(ctx, a, None{})
}

func judgedSource(source, kind, key string) string {
	return "browse:" + source + ":" + kind + ":" + key
}

// Judge teaches Taste from an outside item the account saved or stopped saving, by its prompt,
// where Taste is on; source, kind and key name the item as Hides does.
func Judge(ctx context.Context, tx *sql.Tx, s Services, account int64, source, kind, key, prompt string, saved bool) error {
	if !s.On("taste") {
		return nil
	}
	if !saved {
		return s.Taste().Unjudged(ctx, tx, account, judgedSource(source, kind, key))
	}
	if prompt == "" {
		return nil
	}
	return s.Taste().Judged(ctx, tx, account, judgedSource(source, kind, key), prompt, true)
}

// BringLike likes an item just imported when liked, a query for whether the account likes it on its
// site, finds that it does; Taste counts the two as one.
func BringLike(ctx context.Context, s Services, account int64, item items.Media, liked string, args ...any) (items.Media, error) {
	var on bool
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT EXISTS ("+liked+")", args...).Scan(&on)
	}); err != nil || !on {
		return item, err
	}
	item, changed, err := s.Store.Items.LikeImported(ctx, account, item.ID)
	if changed {
		items.MediaVerdict.Publish(s.Publish, account, item)
	}
	return item, err
}
