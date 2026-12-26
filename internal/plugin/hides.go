package plugin

import (
	"context"
	"database/sql"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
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
}

// List is what account hid, newest first.
func (h Hides) List(ctx context.Context, account int64) ([]Hidden, error) {
	items := []Hidden{}
	err := h.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind,key,name,thumbnail,hidden_at FROM "+h.Table+
			" WHERE account_id=? ORDER BY hidden_at DESC,kind,key", account)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (v Hidden, err error) {
			return v, rows.Scan(&v.Kind, &v.Key, &v.Name, &v.Thumbnail, &v.HiddenAt)
		})
		return err
	})
	return items, err
}

// Change hides what kind and key name, or with no hide unhides it, reporting what changed and
// whether it taught Taste. Unhiding an item takes back what hiding it taught.
func (h Hides) Change(ctx context.Context, account int64, kind, key string, hide *Hide) (HideChange, bool, error) {
	change := HideChange{Action: "unhidden", Kind: kind, Key: key}
	if hide != nil {
		change.Action = "hidden"
		hide.Name = strings.TrimSpace(hide.Name)
	}
	if !slices.Contains(h.Kinds, kind) || key == "" || len(key) > 200 ||
		(hide != nil && (hide.Name == "" || len(hide.Name) > 300 || len(hide.Thumbnail) > 2000)) {
		return change, false, InputError("Name what to hide")
	}
	taught := kind == h.Kinds[0] && h.Enabled("taste") && h.Taste.Judged != nil
	from := judgedSource(h.Source, kind, key)
	err := h.Store.Write(ctx, func(tx *sql.Tx) error {
		if hide == nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM "+h.Table+" WHERE account_id=? AND kind=? AND key=?", account, kind, key); err != nil || !taught {
				return err
			}
			return h.Taste.Unjudged(ctx, tx, account, from)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO "+h.Table+"(account_id,kind,key,name,thumbnail,hidden_at) VALUES (?,?,?,?,?,?)"+
			" ON CONFLICT DO UPDATE SET name=excluded.name,thumbnail=excluded.thumbnail",
			account, kind, key, hide.Name, hide.Thumbnail, time.Now().UnixMilli()); err != nil || !taught || hide.Prompt == "" {
			return err
		}
		return h.Taste.Judged(ctx, tx, account, from, hide.Prompt, false)
	})
	return change, taught && (hide == nil || hide.Prompt != "") && err == nil, err
}

// ListHandler answers what the account hid from its listings, newest first.
func (h Hides) ListHandler(w http.ResponseWriter, r *http.Request, a store.Account) {
	items, err := h.List(r.Context(), a.ID)
	if err != nil {
		Internal(w, err)
		return
	}
	JSON(w, http.StatusOK, map[string]any{"items": items})
}

// ChangeHandler hides something with PUT, naming it, and unhides it with DELETE.
func (h Hides) ChangeHandler(w http.ResponseWriter, r *http.Request, a store.Account, publish func(HideChange)) {
	var input Hide
	var hide *Hide
	if r.Method == http.MethodPut {
		if !Decode(w, r, &input) {
			return
		}
		hide = &input
	}
	change, taught, err := h.Change(r.Context(), a.ID, r.PathValue("kind"), r.PathValue("key"), hide)
	if !Respond(w, err, "") {
		return
	}
	publish(change)
	if taught {
		h.PublishCore(a.ID, "taste.changed", map[string]string{"action": "asks"})
	}
	h.ListHandler(w, r, a)
}

func judgedSource(source, kind, key string) string {
	return "browse:" + source + ":" + kind + ":" + key
}

// Judge teaches Taste from an outside item the account saved or stopped saving, by its prompt,
// where Taste is on; source, kind and key name the item as Hides does.
func Judge(ctx context.Context, tx *sql.Tx, s Services, account int64, source, kind, key, prompt string, saved bool) error {
	if !s.Enabled("taste") || s.Taste.Judged == nil {
		return nil
	}
	if !saved {
		return s.Taste.Unjudged(ctx, tx, account, judgedSource(source, kind, key))
	}
	if prompt == "" {
		return nil
	}
	return s.Taste.Judged(ctx, tx, account, judgedSource(source, kind, key), prompt, true)
}
