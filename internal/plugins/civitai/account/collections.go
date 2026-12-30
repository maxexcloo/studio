package account

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
)

// collections reads and changes one account's Civitai collections with its own API key.
type collections struct{ site.Procedures }

// collection is one of the account's collections, with what a rename has to send back.
type collection struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	Description *string `json:"description"`
	Read        string  `json:"read"`
	Write       string  `json:"write"`
	Type        string  `json:"type"`
	Mode        *string `json:"mode"`
	ArchivedAt  *string `json:"archivedAt"`
	IsOwner     bool    `json:"isOwner"`
}

// collectionTypes are Civitai's collection types for the kinds Studio saves.
var collectionTypes = map[string]string{"model": "Model", "media": "Image"}

const collectionBatch = 100

// all lists the collections the account owns or follows.
func (c collections) all(ctx context.Context) ([]collection, error) {
	var all *[]collection
	if err := c.Call(ctx, "GET", "collection.getAllUser", map[string]any{}, &all); err != nil {
		return nil, err
	}
	// A reply Studio can't read stops the sync rather than reading as an account without collections.
	if all == nil {
		return nil, errors.New("Civitai's reply could not be read")
	}
	return *all, nil
}

// items lists the IDs a collection holds.
func (c collections) items(ctx context.Context, id int64, kind string) (map[int64]bool, error) {
	held := map[int64]bool{}
	input := map[string]any{"collectionId": id, "limit": collectionBatch}
	// A collection past a hundred pages stops the sync rather than reading as one that lost items.
	for range 100 {
		var page struct {
			NextCursor      any `json:"nextCursor"`
			CollectionItems *[]struct {
				Type string `json:"type"`
				Data struct {
					ID int64 `json:"id"`
				} `json:"data"`
			} `json:"collectionItems"`
		}
		if err := c.Call(ctx, "GET", "collection.getAllCollectionItems", input, &page); err != nil {
			return nil, err
		}
		// A reply Studio can't read stops the sync rather than reading as an emptied collection.
		if page.CollectionItems == nil {
			return nil, errors.New("Civitai's reply could not be read")
		}
		for _, item := range *page.CollectionItems {
			if item.Data.ID < 1 {
				return nil, errors.New("Civitai's reply could not be read")
			}
			if (item.Type == "model") == (kind == "model") {
				held[item.Data.ID] = true
			}
		}
		switch cursor := page.NextCursor.(type) {
		case nil:
			return held, nil
		case float64:
			input["cursor"] = strconv.FormatInt(int64(cursor), 10)
		default:
			input["cursor"] = fmt.Sprint(cursor)
		}
	}
	return nil, errors.New("the Civitai collection holds too many items to sync")
}

// create makes a private collection for a kind.
func (c collections) create(ctx context.Context, name, kind string) (int64, error) {
	var made struct {
		ID int64 `json:"id"`
	}
	err := c.Call(ctx, "POST", "collection.upsert", map[string]any{"name": name, "type": collectionTypes[kind], "read": "Private"}, &made)
	if err == nil && made.ID < 1 {
		err = errors.New("Civitai made a collection without an ID")
	}
	return made.ID, err
}

// rename gives a collection a new name, sending back the rest as it stands.
func (c collections) rename(ctx context.Context, item collection, name string) error {
	return c.Call(ctx, "POST", "collection.upsert", map[string]any{"id": item.ID, "name": name, "type": item.Type,
		"description": item.Description, "read": item.Read, "write": item.Write}, nil)
}

// add puts items in a collection and returns those Civitai wouldn't take. Civitai refuses a
// whole batch for one item, so a refused batch goes again one item at a time.
func (c collections) add(ctx context.Context, id int64, kind string, ids []int64) (map[int64]bool, error) {
	declined := map[int64]bool{}
	field := map[string]string{"model": "modelId", "media": "imageId"}[kind]
	for len(ids) > 0 {
		batch := ids[:min(len(ids), collectionBatch)]
		ids = ids[len(batch):]
		err := c.Call(ctx, "POST", "collection.bulkSaveItems", map[string]any{"collectionId": id, field + "s": batch}, nil)
		if !site.Refused(err) {
			if err != nil {
				return nil, err
			}
			continue
		}
		for _, item := range batch {
			err := c.Call(ctx, "POST", "collection.saveItem", map[string]any{"type": collectionTypes[kind], field: item,
				"collections": []map[string]int64{{"collectionId": id}}}, nil)
			if site.Refused(err) {
				declined[item] = true
			} else if err != nil {
				return nil, err
			}
		}
	}
	return declined, nil
}

func (c collections) remove(ctx context.Context, id int64, ids []int64) error {
	for len(ids) > 0 {
		batch := ids[:min(len(ids), collectionBatch)]
		ids = ids[len(batch):]
		err := c.Call(ctx, "POST", "collection.removeFromCollection", map[string]any{"collectionId": id, "itemIds": batch}, nil)
		if !site.Refused(err) {
			if err != nil {
				return err
			}
			continue
		}
		// One item Civitai no longer has refuses the batch; it is gone either way.
		for _, item := range batch {
			err := c.Call(ctx, "POST", "collection.removeFromCollection", map[string]any{"collectionId": id, "itemId": item}, nil)
			if err != nil && !site.Refused(err) {
				return err
			}
		}
	}
	return nil
}
