package browse

import (
	"cmp"
	"context"
	"database/sql"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

var (
	placesChanged = events.Of[placeChange]("civitai.places.changed")
)

const maxPlaces = 100

var creatorName = regexp.MustCompile(`^[\w.-]{1,64}$`)

// searchFields are what a search may hold: its words or tag, and whose or which model's it looks through.
var searchFields = []string{"modelId", "modelVersionId", "postId", "q", "tag", "tagId", "username"}

type placeRef struct {
	// Kind is creator, model or search.
	Kind string `json:"kind"`
	// Key is the creator's name, the model's ID or the search as a query, such as q=moss&tag=style.
	Key string `json:"key"`
}

// savedPlace is a creator followed, or a model or search saved. It opens under every kind of listing,
// so it holds no kind, sort or time.
type savedPlace struct {
	placeRef
	Name string `json:"name"`
}

type placeList struct {
	Items []savedPlace `json:"items"`
}

type PlaceForm struct {
	PlaceKey
	// Name is a model's or search's; a creator goes by their own.
	Name string `json:"name"`
}

type PlaceKey struct {
	Kind string `json:"-" path:"kind"`
	Key  string `json:"-" path:"key"`
}

type placeChange struct {
	Action string `json:"action"`
	placeRef
}

// ListPlaces answers what an account saved, A–Z. Studio keeps it itself: Civitai's public API has no
// follow of its own.
func (s *Service) ListPlaces(ctx context.Context, a accounts.Account, _ plugin.None) (placeList, error) {
	var list placeList
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT kind,key,name FROM civitai_places
			WHERE account_id=? ORDER BY name COLLATE NOCASE,kind,key`, a.ID)
		if err != nil {
			return err
		}
		list.Items, err = database.Collect(rows, func(rows *sql.Rows) (savedPlace, error) {
			var p savedPlace
			err := rows.Scan(&p.Kind, &p.Key, &p.Name)
			return p, err
		})
		return err
	})
	return list, err
}

// SavePlace saves a creator, model or search, or renames a saved search.
func (s *Service) SavePlace(ctx context.Context, a accounts.Account, in PlaceForm) (placeList, error) {
	p := savedPlace{placeRef{in.Kind, in.Key}, strings.TrimSpace(in.Name)}
	switch p.Kind {
	case "creator":
		if !creatorName.MatchString(p.Key) {
			return placeList{}, plugin.ToolError{Message: "Name a Civitai creator"}
		}
		p.Name = p.Key
	case "model":
		if !PositiveID(p.Key) {
			return placeList{}, plugin.ToolError{Message: "Choose a Civitai model"}
		}
		if p.Name == "" {
			id, _ := strconv.ParseInt(p.Key, 10, 64)
			m, err := s.load(ctx, a, id)
			if err != nil {
				return placeList{}, err
			}
			p.Name = m.Name
		}
	case "search":
		if p.Name == "" || len(p.Name) > 200 {
			return placeList{}, plugin.ToolError{Message: "Name the search"}
		}
	default:
		return placeList{}, plugin.Choose([]string{"creator", "model", "search"})
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, "UPDATE civitai_places SET name=? WHERE account_id=? AND kind=? AND key=?", p.Name, a.ID, p.Kind, p.Key)
		if err != nil {
			return err
		}
		if known, err := result.RowsAffected(); err != nil || known > 0 {
			return err
		}
		// One saved before may hold filters a new one doesn't, so only a new one is checked.
		if p.Kind == "search" {
			key, ok := searchKey(p.Key)
			if !ok {
				return plugin.ToolError{Message: "Search for words or a tag to save"}
			}
			p.Key = key
		}
		var others int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_places WHERE account_id=? AND kind=? AND key<>?", a.ID, p.Kind, p.Key).Scan(&others); err != nil {
			return err
		}
		if others >= maxPlaces {
			return plugin.InputError(map[string]string{"creator": "Follow at most 100 creators", "model": "Save at most 100 models", "search": "Save at most 100 searches"}[p.Kind])
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO civitai_places VALUES (?,?,?,?,?)
			ON CONFLICT DO UPDATE SET name=excluded.name`, a.ID, p.Kind, p.Key, p.Name, time.Now().UnixMilli())
		return err
	})
	if err != nil {
		return placeList{}, err
	}
	placesChanged.Publish(s.Publish, a.ID, placeChange{"saved", p.placeRef})
	return s.ListPlaces(ctx, a, plugin.None{})
}

func (s *Service) RemovePlace(ctx context.Context, a accounts.Account, in PlaceKey) (placeList, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_places WHERE account_id=? AND kind=? AND key=?", a.ID, in.Kind, in.Key)
		return err
	})
	if err != nil {
		return placeList{}, err
	}
	placesChanged.Publish(s.Publish, a.ID, placeChange{"removed", placeRef{in.Kind, in.Key}})
	return s.ListPlaces(ctx, a, plugin.None{})
}

// searchKey writes a search one way, so the same one is saved once, and reports whether it is one to
// save: words or a tag, with nothing of the kind, sort, time or filters it was seen under.
func searchKey(raw string) (string, bool) {
	query, err := url.ParseQuery(raw)
	if err != nil || len(raw) > 2000 || cmp.Or(query.Get("q"), query.Get("tag")) == "" || query.Has("tagId") && !query.Has("tag") {
		return "", false
	}
	for field, values := range query {
		if !slices.Contains(searchFields, field) || len(values) != 1 || values[0] == "" ||
			(strings.HasSuffix(field, "Id") && !PositiveID(values[0])) || (field == "username" && !creatorName.MatchString(values[0])) {
			return "", false
		}
	}
	return query.Encode(), true
}

func PositiveID(value string) bool {
	id, err := strconv.ParseInt(value, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == value
}

// renamePlaces keeps saved models under the names Civitai gives them now.
func (s *Service) renamePlaces(ctx context.Context, a accounts.Account, models []Model) error {
	saved, err := s.ListPlaces(ctx, a, plugin.None{})
	if err != nil {
		return err
	}
	for _, p := range saved.Items {
		i := slices.IndexFunc(models, func(m Model) bool { return p.Kind == "model" && strconv.FormatInt(m.ID, 10) == p.Key })
		if i < 0 || models[i].Name == "" || models[i].Name == p.Name {
			continue
		}
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "UPDATE civitai_places SET name=? WHERE account_id=? AND kind='model' AND key=?", models[i].Name, a.ID, p.Key)
			return err
		}); err != nil {
			return err
		}
		placesChanged.Publish(s.Publish, a.ID, placeChange{"saved", p.placeRef})
	}
	return nil
}
