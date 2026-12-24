package civitai

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const maxFollows = 100

var (
	creatorName       = regexp.MustCompile(`^[\w.-]{1,64}$`)
	errTooManyFollows = errors.New("Too many creators")
)

// listFollows answers the creators an account follows, A–Z. Studio keeps them itself: Civitai's
// public API has no follow of its own.
func (s *service) listFollows(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	items := []string{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT username FROM civitai_follows
			WHERE account_id=? ORDER BY username`, a.ID)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var name string
			err := rows.Scan(&name)
			return name, err
		})
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items})
}

func (s *service) follow(w http.ResponseWriter, r *http.Request, a store.Account) {
	name := r.PathValue("username")
	if !creatorName.MatchString(name) {
		plugin.Problem(w, 400, "Name a Civitai creator")
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var others int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_follows WHERE account_id=? AND username<>?", a.ID, name).Scan(&others); err != nil {
			return err
		}
		if others >= maxFollows {
			return errTooManyFollows
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO civitai_follows VALUES (?,?,?) ON CONFLICT DO NOTHING", a.ID, name, time.Now().UnixMilli())
		return err
	})
	if errors.Is(err, errTooManyFollows) {
		plugin.Problem(w, 400, "Follow at most 100 creators")
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "follows.changed", map[string]string{"action": "followed", "username": name})
	s.listFollows(w, r, a)
}

func (s *service) unfollow(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	name := r.PathValue("username")
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_follows WHERE account_id=? AND username=?", a.ID, name)
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	s.Publish(a.ID, "follows.changed", map[string]string{"action": "unfollowed", "username": name})
	s.listFollows(w, r, a)
}

// listHides answers what the account hid from its listings, newest first.
func (s *service) listHides(w http.ResponseWriter, r *http.Request, a store.Account) {
	items, err := s.hiding.List(r.Context(), a.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"items": items})
}

// changeHide hides something with PUT, naming it, and unhides it with DELETE.
func (s *service) changeHide(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input plugin.Hide
	hide := (*plugin.Hide)(nil)
	if r.Method == http.MethodPut {
		if !plugin.Decode(w, r, &input) {
			return
		}
		hide = &input
	}
	change, taught, err := s.hiding.Change(r.Context(), a.ID, r.PathValue("kind"), r.PathValue("key"), hide)
	if !plugin.Respond(w, err, "") {
		return
	}
	s.Publish(a.ID, "hides.changed", change)
	if taught {
		s.PublishCore(a.ID, "taste.changed", map[string]string{"action": "asks"})
	}
	s.listHides(w, r, a)
}
