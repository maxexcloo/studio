package civitai

import (
	"context"
	"database/sql"
	"io/fs"
	"net/url"

	"github.com/maxexcloo/studio/internal/store"
)

// LegacyPage is a creator or search legacy saved: a name and the browser path it opened, which
// named model types as Civitai does (`types=LORA`).
type LegacyPage struct{ ID, Name, Path string }

// page reports the page a legacy one becomes, and whether Studio can hold it.
func (l LegacyPage) page() (savedPage, bool) {
	p := savedPage{ID: l.ID, Name: l.Name, Path: l.Path}
	u, err := url.Parse(l.Path)
	if err != nil {
		return p, false
	}
	query := u.Query()
	if legacy, ok := query["types"]; ok {
		query.Del("types")
		for _, name := range legacy {
			for kind, civitai := range modelTypes {
				if civitai == name {
					query.Add("types", kind)
				}
			}
		}
		if len(query["types"]) != len(legacy) {
			return p, false
		}
		u.RawQuery = query.Encode()
		p.Path = u.String()
	}
	return p, p.normalise()
}

// Valid reports whether Studio can hold the page.
func (l LegacyPage) Valid() bool {
	_, ok := l.page()
	return ok
}

// ImportPages saves an account's valid legacy pages, replacing their earlier imports.
func ImportPages(ctx context.Context, db *store.Store, account int64, pages []LegacyPage) error {
	migrations, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(ctx, "civitai", migrations); err != nil {
		return err
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		for _, l := range pages {
			p, _ := l.page()
			if err := putPage(ctx, tx, account, p); err != nil {
				return err
			}
		}
		return nil
	})
}
