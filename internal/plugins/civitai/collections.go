package civitai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// collections reads and changes one account's Civitai collections with its own API key, through
// the API Civitai's site and its own tools use: the public one reads public collections only.
type collections struct{ client *remote.Client }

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

func (s *service) collections(key string) (collections, error) {
	// It sits beside the public API: /api/trpc by /api/v1.
	base := *s.client.Base
	base.Path = strings.TrimSuffix(base.Path, "/v1") + "/trpc"
	client, err := remote.New(base.String(), key, 30*time.Second)
	return collections{client}, err
}

// call runs a procedure, a query as GET and a change as POST.
func (c collections) call(ctx context.Context, method, procedure string, input, out any) error {
	body, err := json.Marshal(map[string]any{"json": input})
	if err != nil {
		return err
	}
	path := "/" + procedure
	if method == "GET" {
		path, body = path+"?input="+url.QueryEscape(string(body)), nil
	}
	var reply struct {
		Result struct{ Data json.RawMessage }
	}
	if err := c.client.JSON(ctx, method, path, body, &reply); err != nil {
		return err
	}
	if out == nil {
		return nil
	}
	data := reply.Result.Data
	// Civitai is moving its replies from an object holding the value to a flattened string.
	var flat string
	if json.Unmarshal(data, &flat) == nil {
		value, err := unflatten(flat)
		if err != nil {
			return err
		}
		if data, err = json.Marshal(value); err != nil {
			return err
		}
	} else {
		var wrapped struct{ JSON json.RawMessage }
		if err := json.Unmarshal(data, &wrapped); err != nil {
			return err
		}
		data = wrapped.JSON
	}
	return json.Unmarshal(data, out)
}

// unflatten reads a devalue string: a list of values in which objects and arrays hold the places
// of their members, and a negative place is a value JSON has no word for.
func unflatten(text string) (any, error) {
	var values []any
	if err := json.Unmarshal([]byte(text), &values); err != nil {
		// A lone number stands for undefined and its kin.
		var constant float64
		if json.Unmarshal([]byte(text), &constant) == nil {
			return nil, nil
		}
		return nil, errors.New("Civitai's reply could not be read")
	}
	var at func(place any, depth int) (any, error)
	at = func(place any, depth int) (any, error) {
		n, ok := place.(float64)
		if !ok || math.IsNaN(n) || math.IsInf(n, 0) || depth > 64 {
			return nil, errors.New("Civitai's reply could not be read")
		}
		if n < 0 {
			return nil, nil
		}
		if n >= float64(len(values)) || n != math.Trunc(n) {
			return nil, errors.New("Civitai's reply could not be read")
		}
		switch value := values[int(n)].(type) {
		case map[string]any:
			out := make(map[string]any, len(value))
			for name, member := range value {
				v, err := at(member, depth+1)
				if err != nil {
					return nil, err
				}
				out[name] = v
			}
			return out, nil
		case []any:
			// A list that opens with a name is a typed value; a date keeps its text.
			if len(value) > 0 {
				if name, typed := value[0].(string); typed {
					if name == "Date" && len(value) == 2 {
						return value[1], nil
					}
					return nil, nil
				}
			}
			out := make([]any, len(value))
			for i, member := range value {
				v, err := at(member, depth+1)
				if err != nil {
					return nil, err
				}
				out[i] = v
			}
			return out, nil
		default:
			return value, nil
		}
	}
	return at(float64(0), 0)
}

// refused reports whether Civitai turned a request down for what it asked, rather than for the
// key, its limits or a fault of Civitai's own.
func refused(err error) bool {
	upstream, ok := errors.AsType[*remote.Error](err)
	return ok && (upstream.Status == 400 || upstream.Status == 404 || upstream.Status == 409 || upstream.Status == 422)
}

// all lists the collections the account owns or follows.
func (c collections) all(ctx context.Context) ([]collection, error) {
	var all *[]collection
	if err := c.call(ctx, "GET", "collection.getAllUser", map[string]any{}, &all); err != nil {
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
		if err := c.call(ctx, "GET", "collection.getAllCollectionItems", input, &page); err != nil {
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
	err := c.call(ctx, "POST", "collection.upsert", map[string]any{"name": name, "type": collectionTypes[kind], "read": "Private"}, &made)
	if err == nil && made.ID < 1 {
		err = errors.New("Civitai made a collection without an ID")
	}
	return made.ID, err
}

// rename gives a collection a new name, sending back the rest as it stands.
func (c collections) rename(ctx context.Context, item collection, name string) error {
	return c.call(ctx, "POST", "collection.upsert", map[string]any{"id": item.ID, "name": name, "type": item.Type,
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
		err := c.call(ctx, "POST", "collection.bulkSaveItems", map[string]any{"collectionId": id, field + "s": batch}, nil)
		if !refused(err) {
			if err != nil {
				return nil, err
			}
			continue
		}
		for _, item := range batch {
			err := c.call(ctx, "POST", "collection.saveItem", map[string]any{"type": collectionTypes[kind], field: item,
				"collections": []map[string]int64{{"collectionId": id}}}, nil)
			if refused(err) {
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
		err := c.call(ctx, "POST", "collection.removeFromCollection", map[string]any{"collectionId": id, "itemIds": batch}, nil)
		if !refused(err) {
			if err != nil {
				return err
			}
			continue
		}
		// One item Civitai no longer has refuses the batch; it is gone either way.
		for _, item := range batch {
			err := c.call(ctx, "POST", "collection.removeFromCollection", map[string]any{"collectionId": id, "itemId": item}, nil)
			if err != nil && !refused(err) {
				return err
			}
		}
	}
	return nil
}
