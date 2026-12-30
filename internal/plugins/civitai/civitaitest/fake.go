package civitaitest

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
)

// Civitai is an account's collections behind Civitai's own API, for the key "good".
type Civitai struct {
	Mu          sync.Mutex
	next        int64
	Collections map[int64]*Collection
	// Gone are items Civitai no longer has, which it refuses to collect.
	Gone map[int64]bool
	// Calls counts the requests each procedure took.
	Calls map[string]int
	Down  bool
	// Stall holds the next read of an account's collections until it closes; stalled closes once
	// that read has arrived.
	Stall, Stalled chan struct{}
}

type Collection struct {
	// owner is the key of the account it belongs to.
	Name, Kind, Read, owner string
	Items                   map[int64]bool
}

func (f *Civitai) Add(name, kind string, items ...int64) int64 {
	f.next++
	c := &Collection{Name: name, Kind: kind, owner: "good", Items: map[int64]bool{}}
	for _, id := range items {
		c.Items[id] = true
	}
	f.Collections[f.next] = c
	return f.next
}

func (f *Civitai) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.Mu.Lock()
	stall := f.Stall
	if stall != nil && strings.HasSuffix(r.URL.Path, "collection.getAllUser") {
		f.Stall = nil
		f.Mu.Unlock()
		close(f.Stalled)
		select {
		case <-stall:
		case <-r.Context().Done():
		}
		f.Mu.Lock()
	}
	defer f.Mu.Unlock()
	if f.Down {
		w.WriteHeader(503)
		return
	}
	// Two accounts' keys work: painter's and sculptor's.
	key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if key != "good" && key != "other" {
		w.WriteHeader(401)
		io.WriteString(w, `{"error":{"json":{"message":"Please use the public API instead","data":{"code":"UNAUTHORIZED"}}}}`)
		return
	}
	if r.URL.Path == "/me" {
		if key == "other" {
			io.WriteString(w, `{"id":2,"username":"sculptor"}`)
			return
		}
		io.WriteString(w, `{"id":1,"username":"painter"}`)
		return
	}
	procedure := strings.TrimPrefix(r.URL.Path, "/trpc/")
	f.Calls[procedure]++
	var body struct {
		JSON struct {
			ID, CollectionID, ModelID, ImageID, ItemID, EntityID int64
			Name, Type, Read, Cursor, EntityType                 string
			ModelIDs, ImageIDs, ItemIDs                          []int64
			Collections                                          []struct{ CollectionID int64 }
		}
	}
	raw := []byte(r.URL.Query().Get("input"))
	if r.Method == "POST" {
		raw, _ = io.ReadAll(r.Body)
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		w.WriteHeader(400)
		return
	}
	in := body.JSON
	refuse := func(status int) {
		w.WriteHeader(status)
		io.WriteString(w, `{"error":{"json":{"message":"Item not found"}}}`)
	}
	answer := func(v any) {
		json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"data": map[string]any{"json": v}}})
	}
	switch procedure {
	case "collection.getAllUser":
		list := []map[string]any{{"id": 900, "name": "Contest", "type": "Image", "mode": "Contest", "isOwner": true},
			{"id": 901, "name": "Someone Else's", "type": "Model", "mode": nil, "isOwner": false}}
		for _, id := range slices.Sorted(maps.Keys(f.Collections)) {
			c := f.Collections[id]
			if c.owner != key {
				continue
			}
			list = append(list, map[string]any{"id": id, "name": c.Name, "type": c.Kind, "read": c.Read, "mode": nil, "isOwner": true})
		}
		answer(list)
	case "collection.getAllCollectionItems":
		c := f.Collections[in.CollectionID]
		if c == nil {
			refuse(404)
			return
		}
		ids := slices.Sorted(maps.Keys(c.Items))
		// Two items a page, the second page in the flattened form Civitai is moving to.
		if in.Cursor == "" && len(ids) > 2 {
			answer(map[string]any{"nextCursor": 2, "collectionItems": fakeItems(c.Kind, ids[:2])})
			return
		}
		if in.Cursor != "" {
			flat := []any{map[string]int{"nextCursor": -1, "collectionItems": 1}, []int{}}
			for _, id := range ids[2:] {
				n := len(flat)
				flat[1] = append(flat[1].([]int), n)
				flat = append(flat, map[string]int{"type": n + 1, "data": n + 2}, strings.ToLower(c.Kind), map[string]int{"id": n + 3}, id)
			}
			text, _ := json.Marshal(flat)
			json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"data": string(text)}})
			return
		}
		answer(map[string]any{"nextCursor": nil, "collectionItems": fakeItems(c.Kind, ids)})
	case "collection.upsert":
		if c := f.Collections[in.ID]; c != nil {
			c.Name = in.Name
			answer(map[string]any{"id": in.ID})
			return
		}
		id := f.Add(in.Name, in.Type)
		f.Collections[id].Read, f.Collections[id].owner = in.Read, key
		answer(map[string]any{"id": id})
	case "collection.bulkSaveItems", "collection.saveItem":
		ids := append(append(in.ModelIDs, in.ImageIDs...), in.ModelID, in.ImageID)
		if len(in.Collections) > 0 {
			in.CollectionID = in.Collections[0].CollectionID
		}
		c := f.Collections[in.CollectionID]
		if c == nil || slices.ContainsFunc(ids, func(id int64) bool { return f.Gone[id] }) {
			refuse(404)
			return
		}
		for _, id := range ids {
			if id > 0 {
				c.Items[id] = true
			}
		}
		answer(map[string]any{"status": "added"})
	case "collection.removeFromCollection":
		for _, id := range append(in.ItemIDs, in.ItemID) {
			delete(f.Collections[in.CollectionID].Items, id)
		}
		answer(map[string]any{})
	case "commentv3.getSection":
		// An image's two threads over two pages; a model has none, and anything else isn't there.
		switch {
		case in.EntityType == "model":
			answer(map[string]any{"comments": []any{}, "rootIds": []int64{}, "children": map[string]any{}, "nextCursor": nil})
		case in.EntityType != "image" || in.EntityID != 10:
			refuse(404)
		case in.Cursor == "":
			answer(map[string]any{
				"comments": []map[string]any{
					{"id": 1, "content": "<p>Lovely <strong>ink</strong></p>", "createdAt": "2026-11-02T00:00:00.000Z", "reactionCount": 3, "user": map[string]any{"username": "robin"}},
					{"id": 2, "content": "<p>Thanks</p>", "createdAt": "2026-11-02T01:00:00.000Z", "user": map[string]any{"username": "painter"}},
					{"id": 3, "deleted": true, "content": "", "createdAt": "2026-11-02T02:00:00.000Z", "user": nil},
				},
				"rootIds":    []int64{1, 3},
				"children":   map[string]any{"1": map[string]any{"ids": []int64{2}, "nextCursor": nil}},
				"nextCursor": "next",
			})
		default:
			answer(map[string]any{
				"comments":   []map[string]any{{"id": 4, "content": "<p>Older</p>", "createdAt": "2026-11-01T00:00:00.000Z", "user": map[string]any{"username": "wren"}}},
				"rootIds":    []int64{4},
				"children":   map[string]any{},
				"nextCursor": nil,
			})
		}
	default:
		w.WriteHeader(404)
	}
}

func fakeItems(kind string, ids []int64) []map[string]any {
	items := []map[string]any{}
	for _, id := range ids {
		items = append(items, map[string]any{"type": strings.ToLower(kind), "data": map[string]any{"id": id}})
	}
	return items
}
