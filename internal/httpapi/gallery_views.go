package httpapi

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type viewID struct {
	View string `json:"-" path:"view"`
}

func (a API) views(ctx context.Context, account store.Account, _ plugin.None) ([]store.View, error) {
	var families *library.ModelFamilies
	views, err := a.DB.Views(ctx, account.ID, func(f *store.GalleryFilter) {
		if len(f.Families) == 0 {
			return
		}
		if families == nil {
			loaded := library.LoadModelFamilies(ctx, a.Radiance, a.DB)
			families = &loaded
		}
		families.Apply(f)
	})
	return views, itemError(err)
}

func (a API) deleteView(ctx context.Context, account store.Account, in viewID) (plugin.None, error) {
	err := a.DB.DeleteView(ctx, account.ID, in.View)
	if err == nil {
		store.ViewDeleted.Publish(a.Events.Publish, account.ID, store.Removed{ID: in.View})
	}
	return plugin.None{}, itemError(err)
}

type viewForm struct {
	viewID
	Name    string              `json:"name"`
	Filters store.GalleryFilter `json:"filters"`
}

// saveView saves the view its address names, or a new one.
func (a API) saveView(ctx context.Context, account store.Account, in viewForm) (store.View, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 80 || !a.filterValid(in.Filters) {
		return store.View{}, plugin.ToolError{Message: "Provide a view name and valid filters"}
	}
	if len(in.View) > 128 {
		return store.View{}, plugin.ToolError{Message: "Invalid view ID"}
	}
	raw, err := json.Marshal(in.Filters)
	if err != nil {
		return store.View{}, err
	}
	view := store.View{ID: cmp.Or(in.View, rand.Text()), Name: in.Name, Filters: raw}
	if err := a.DB.PutView(ctx, account.ID, view); err != nil {
		return store.View{}, itemError(err)
	}
	if len(in.Filters.Families) > 0 {
		library.LoadModelFamilies(ctx, a.Radiance, a.DB).Apply(&in.Filters)
	}
	if view.Count, err = a.DB.CountGallery(ctx, account.ID, in.Filters); err != nil {
		return store.View{}, itemError(err)
	}
	store.ViewSaved.Publish(a.Events.Publish, account.ID, view)
	return view, nil
}
