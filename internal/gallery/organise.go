package gallery

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

const (
	// MaxCollectionName and MaxViewName bound the names people give, in bytes.
	MaxCollectionName = 120
	MaxViewName       = 80
	// maxRecordID bounds the ID an address gives a collection or view.
	maxRecordID = 128
)

// CollectionNamed finds a collection by its name in any case.
func CollectionNamed(collections []listing.Collection, name string) (listing.Collection, bool) {
	for _, c := range collections {
		if strings.EqualFold(c.Name, name) {
			return c, true
		}
	}
	return listing.Collection{}, false
}

// ViewNamed finds a saved view by its name in any case.
func ViewNamed(views []listing.View, name string) (found listing.View, ok bool) {
	for _, v := range views {
		if strings.EqualFold(v.Name, name) {
			found, ok = v, true
		}
	}
	return found, ok
}

// SaveCollection names the collection with an ID, or a new one without, and with ids makes them all
// it holds.
func (a Actions) SaveCollection(ctx context.Context, account int64, id, name string, ids *[]int64) (listing.Collection, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > MaxCollectionName || len(id) > maxRecordID || ids != nil && len(*ids) > 0 && !items.ValidSelection(*ids) {
		return listing.Collection{}, ErrCollection
	}
	saved, err := a.DB.Listing.SaveCollection(ctx, account, listing.Collection{ID: cmp.Or(id, rand.Text()), Name: name}, ids)
	if err == nil {
		listing.CollectionSaved.Publish(a.Publish, account, saved)
	}
	return saved, err
}

// Collect adds items to the collection with a name in any case, or to a new one.
func (a Actions) Collect(ctx context.Context, account int64, name string, ids []int64) (listing.Collection, error) {
	found, err := a.FindCollection(ctx, account, name)
	if _, unnamed := errors.AsType[NameError](err); unnamed {
		return a.SaveCollection(ctx, account, "", name, &ids)
	}
	if err != nil {
		return listing.Collection{}, err
	}
	return a.ChangeCollection(ctx, account, found.ID, ids, true)
}

// ChangeCollection adds items to a collection, or takes them out.
func (a Actions) ChangeCollection(ctx context.Context, account int64, id string, ids []int64, add bool) (listing.Collection, error) {
	saved, err := a.DB.Listing.ChangeCollectionMedia(ctx, account, id, ids, add)
	if err == nil {
		listing.CollectionSaved.Publish(a.Publish, account, saved)
	}
	return saved, err
}

// DeleteCollection deletes a collection, keeping its items.
func (a Actions) DeleteCollection(ctx context.Context, account int64, id string) error {
	err := a.DB.Listing.DeleteCollection(ctx, account, id)
	if err == nil {
		listing.CollectionDeleted.Publish(a.Publish, account, events.Removed{ID: id})
	}
	return err
}

// Views lists the account's saved views, each with how many items it keeps now.
func (a Actions) Views(ctx context.Context, account int64) ([]listing.View, error) {
	var families Families
	return a.DB.Listing.Views(ctx, account, func(f *listing.GalleryFilter) {
		if len(f.Families) == 0 {
			return
		}
		if families == nil {
			families = a.Families(ctx)
		}
		families.Apply(f)
	})
}

// SaveView saves a filter as the view with an ID, or as a new one without.
func (a Actions) SaveView(ctx context.Context, account int64, id, name string, f listing.GalleryFilter) (listing.View, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > MaxViewName || !a.Valid(f) {
		return listing.View{}, ErrView
	}
	if len(id) > maxRecordID {
		return listing.View{}, ErrViewID
	}
	raw, err := json.Marshal(f)
	if err != nil {
		return listing.View{}, err
	}
	view := listing.View{ID: cmp.Or(id, rand.Text()), Name: name, Filters: raw}
	if err := a.DB.Listing.PutView(ctx, account, view); err != nil {
		return listing.View{}, err
	}
	a.applyFamilies(ctx, &f)
	if view.Count, err = a.DB.Listing.CountGallery(ctx, account, f); err != nil {
		return listing.View{}, err
	}
	listing.ViewSaved.Publish(a.Publish, account, view)
	return view, nil
}

// SaveSearch saves the filter a search describes as the view with a name, replacing one of that name
// in any case. It refuses a filter the gallery can't open.
func (a Actions) SaveSearch(ctx context.Context, account int64, name string, s Search) (listing.View, error) {
	views, err := a.DB.Listing.Views(ctx, account)
	if err != nil {
		return listing.View{}, err
	}
	collections, err := a.DB.Listing.Collections(ctx, account)
	if err != nil {
		return listing.View{}, err
	}
	f, err := a.Filter(s, views, collections)
	if err != nil {
		return listing.View{}, err
	}
	if !Opens(f) {
		return listing.View{}, ErrOpens
	}
	replaced, _ := ViewNamed(views, strings.TrimSpace(name))
	return a.SaveView(ctx, account, replaced.ID, name, f)
}

// RenameView gives a saved view a new name.
func (a Actions) RenameView(ctx context.Context, account int64, view listing.View, name string) (listing.View, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > MaxViewName {
		return listing.View{}, ErrView
	}
	renamed := listing.View{ID: view.ID, Name: name, Filters: view.Filters}
	if err := a.DB.Listing.PutView(ctx, account, renamed); err != nil {
		return listing.View{}, err
	}
	listing.ViewSaved.Publish(a.Publish, account, renamed)
	return renamed, nil
}

// DeleteView deletes a saved view.
func (a Actions) DeleteView(ctx context.Context, account int64, id string) error {
	err := a.DB.Listing.DeleteView(ctx, account, id)
	if err == nil {
		listing.ViewDeleted.Publish(a.Publish, account, events.Removed{ID: id})
	}
	return err
}

// Opens reports whether the gallery can open on a filter saved as a view: it keeps no set or dates,
// and opens on one of a collection, the archive, imports and uploads at a time.
func Opens(f listing.GalleryFilter) bool {
	places := 0
	for _, on := range []bool{f.Collection != "", f.Review != "", f.Imported, f.Uploads} {
		if on {
			places++
		}
	}
	return f.Set == 0 && f.From == nil && f.Until == nil && (f.Review == "" || f.Review == "archived") && places <= 1
}

// UpdateSet names, notes or pins a result set, leaving a nil field as it is and trimming the others.
func (a Actions) UpdateSet(ctx context.Context, account, id int64, title, notes *string, pinned *bool) (items.GallerySet, error) {
	title, notes = trimmed(title), trimmed(notes)
	if title != nil && len(*title) > items.MaxTitle {
		return items.GallerySet{}, ErrSetTitle
	}
	if notes != nil && len(*notes) > items.MaxNotes {
		return items.GallerySet{}, ErrSetNotes
	}
	if err := a.DB.Items.UpdateSet(ctx, account, id, title, notes, pinned); err != nil {
		return items.GallerySet{}, err
	}
	sets, err := a.DB.Listing.Sets(ctx, account, listing.GalleryFilter{Set: id}, 0, 1)
	if err != nil || len(sets) == 0 {
		return items.GallerySet{}, cmp.Or(err, sql.ErrNoRows)
	}
	items.SetUpdated.Publish(a.Publish, account, sets[0])
	return sets[0], nil
}

func trimmed(words *string) *string {
	if words == nil {
		return nil
	}
	short := strings.TrimSpace(*words)
	return &short
}
