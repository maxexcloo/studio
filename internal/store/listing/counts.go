package listing

import (
	"context"

	"github.com/maxexcloo/studio/internal/store/provenance"
	"golang.org/x/sync/errgroup"
)

// GalleryCounts is how many items each page of the gallery holds.
type GalleryCounts struct {
	All      int `json:"all"`
	Archived int `json:"archived"`
	// Best reports whether Best First can rank the account's items, which the route fills in.
	Best bool `json:"best"`
	// Chats is how many tiles the Chats view lists: one per chat.
	Chats   int `json:"chats"`
	Civitai int `json:"civitai"`
	// Compared is how many of All a comparison includes.
	Compared int `json:"compared"`
	// Comparisons is how many tiles the Comparisons view lists: one per comparison in use.
	Comparisons int `json:"comparisons"`
	Disliked    int `json:"disliked"`
	Dream       int `json:"dream"`
	Imported    int `json:"imported"`
	Liked       int `json:"liked"`
	Reddit      int `json:"reddit"`
	Review      int `json:"review"`
	// Runs is how many tiles the Runs view lists: one per run and one per item in no run.
	Runs    int `json:"runs"`
	Uploads int `json:"uploads"`
}

// CountPages counts what the gallery's pages hold for one kind of output; Review counts what its
// page opens on, the pending items not yet viewed. One covering scan of media_listed counts the
// plain views and Chats; grouped sets and comparisons run beside it on their own connections.
func (s *Store) CountPages(ctx context.Context, account int64, kind string) (GalleryCounts, error) {
	var out GalleryCounts
	var soloRuns, setRuns int
	group, ctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		listed := "NOT " + provenance.ImportedSQL + " AND review <> 'archived' AND verdict <> 'hide'"
		imp := provenance.ImportedSQL + " AND review <> 'archived' AND verdict <> 'hide'"
		return s.db.ReadDB.QueryRowContext(ctx, `SELECT
			coalesce(sum(`+listed+`), 0),
			coalesce(sum(`+listed+` AND origin = 'dream'), 0),
			coalesce(sum(`+listed+` AND verdict = 'star'), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review = 'pending' AND verdict = 'neutral' AND viewed_at IS NULL), 0),
			coalesce(sum(`+imp+`), 0),
			coalesce(sum(`+imp+` AND origin = 'civitai'), 0),
			coalesce(sum(`+imp+` AND origin = 'reddit'), 0),
			coalesce(sum(`+imp+` AND `+provenance.UploadedSQL+`), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review = 'archived' AND verdict <> 'hide'), 0),
			coalesce(sum(NOT `+provenance.ImportedSQL+` AND review <> 'archived' AND verdict = 'hide'), 0),
			coalesce(sum(`+listed+` AND set_id IS NULL), 0)
			FROM media
			WHERE account_id = ? AND kind = ? AND hidden = 0 AND (deleted_at IS NOT NULL) = 0`, account, kind).
			Scan(&out.All, &out.Dream, &out.Liked, &out.Review,
				&out.Imported, &out.Civitai, &out.Reddit, &out.Uploads,
				&out.Archived, &out.Disliked, &soloRuns)
	})
	group.Go(func() error {
		return s.db.ReadDB.QueryRowContext(ctx, `SELECT count(DISTINCT origin_ref)
			FROM media INDEXED BY media_origin_ref
			WHERE account_id = ? AND origin_ref <> '' AND origin_ref NOT LIKE 'trail:%'
				AND origin = 'chat' AND kind = ? AND hidden = 0 AND deleted_at IS NULL
				AND verdict <> 'hide' AND review <> 'archived'`, account, kind).Scan(&out.Chats)
	})
	group.Go(func() error {
		// SQLite guarantees bare columns in a GROUP BY with one max() come from the max row.
		return s.db.ReadDB.QueryRowContext(ctx, `SELECT count(*) FROM (
			SELECT origin, max(printf('%020d.%020d', created_at, id))
			FROM media
			WHERE account_id = ? AND kind = ? AND hidden = 0 AND (deleted_at IS NOT NULL) = 0
				AND verdict <> 'hide' AND review <> 'archived' AND set_id IS NOT NULL
			GROUP BY set_id
		) WHERE NOT `+provenance.ImportedSQL, account, kind).Scan(&setRuns)
	})
	for count, filter := range map[*int]GalleryFilter{
		&out.Compared:    {Kind: kind, Comparison: "compared"},
		&out.Comparisons: {Kind: kind, Comparisons: true},
	} {
		group.Go(func() (err error) {
			*count, err = s.CountGallery(ctx, account, filter)
			return err
		})
	}
	err := group.Wait()
	out.Runs = soloRuns + setRuns
	return out, err
}
