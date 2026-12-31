package gallery

import (
	"context"
	"net/url"
	"slices"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Selection is the items a request works on, by their IDs or by a listing.
type Selection struct {
	IDs []int64 `json:"ids,omitempty"`
	// Query, a gallery listing's query string, selects every item it matches up to UpTo (when set),
	// less those in Except, such as after Select All reached past the 100 IDs a request may name.
	Query  string  `json:"query,omitempty"`
	Except []int64 `json:"except,omitempty"`
	UpTo   int64   `json:"upTo,omitempty"`
}

// Selected gives the selection's IDs; allowEmpty permits a query selection that matches nothing.
func (a API) Selected(ctx context.Context, owner int64, s Selection, allowEmpty bool) ([]int64, error) {
	if s.Query == "" {
		if !items.ValidSelection(s.IDs) {
			return nil, Error(gallery.ErrSelection)
		}
		return s.IDs, nil
	}
	values, err := url.ParseQuery(s.Query)
	if err != nil {
		return nil, Error(gallery.ErrFilter)
	}
	query, err := MediaQueryOf(values).parse()
	if err != nil {
		return nil, err
	}
	ids, err := a.Actions.Select(ctx, owner, query, s.UpTo, s.Except)
	if err != nil {
		return nil, listingError(err)
	}
	if len(ids) == 0 && !allowEmpty {
		return nil, Error(gallery.ErrNothingSelected)
	}
	return ids, nil
}

type bulkForm struct {
	Selection
	Action string `json:"action"`
}

type bulkResult struct {
	ID    int64  `json:"id"`
	Error string `json:"error,omitempty"`
	// Was is the verdict a rated item had, which Undo gives back.
	Was string `json:"was,omitempty"`
}

func (a API) bulkMedia(ctx context.Context, account accounts.Account, in bulkForm) ([]bulkResult, error) {
	if !slices.Contains(gallery.BulkActions, in.Action) {
		return nil, Error(gallery.ErrBulk)
	}
	ids, err := a.Selected(ctx, account.ID, in.Selection, in.Action == "viewed" || in.Action == "unviewed")
	if err != nil {
		return nil, err
	}
	changed, err := a.Actions.Bulk(ctx, account, ids, in.Action)
	if err != nil {
		return nil, Error(err)
	}
	results := make([]bulkResult, len(changed))
	for i, item := range changed {
		results[i] = bulkResult(item)
	}
	return results, nil
}
