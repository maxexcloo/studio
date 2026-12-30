package gallery

import (
	"context"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/listing"
)

type viewID struct {
	View string `json:"-" path:"view"`
}

func (a API) views(ctx context.Context, account accounts.Account, _ plugin.None) ([]listing.View, error) {
	views, err := a.Actions.Views(ctx, account.ID)
	return views, Error(err)
}

func (a API) deleteView(ctx context.Context, account accounts.Account, in viewID) (plugin.None, error) {
	return plugin.None{}, Error(a.Actions.DeleteView(ctx, account.ID, in.View))
}

type viewForm struct {
	viewID
	Name    string                `json:"name"`
	Filters listing.GalleryFilter `json:"filters"`
}

// saveView saves the view its address names, or a new one.
func (a API) saveView(ctx context.Context, account accounts.Account, in viewForm) (listing.View, error) {
	view, err := a.Actions.SaveView(ctx, account.ID, in.View, in.Name, in.Filters)
	return view, Error(err)
}
