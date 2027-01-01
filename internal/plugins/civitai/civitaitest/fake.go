package civitaitest

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
)

// Civitai is an account's collections and posts behind Civitai's own API, for the key "good".
type Civitai struct {
	Mu          sync.Mutex
	next        int64
	Collections map[int64]*Collection
	// Gone are items Civitai no longer has, which it refuses to collect.
	Gone map[int64]bool
	// Calls counts the requests each procedure took.
	Calls map[string]int
	Down  bool
	// Scope is what the keys may do, as Civitai numbers it; 0 says nothing of it. Only full access sees drafts.
	Scope int64
	// Status is how the accounts stand, such as muted.
	Status string
	// Files are the uploads by name, and Posts the posts made of them.
	Files map[string]Upload
	Posts map[int64]*Post
	// Create is what the next post.createWithImages does: "lost" makes the post and answers 503, "never" makes
	// none and answers 503, "part" leaves one of its files out and answers 503, and "refuse" answers 400.
	Create string
	// FailUploads refuses files as they are sent.
	FailUploads bool
	// Stall holds the next read of an account's collections until it closes; stalled closes once
	// that read has arrived.
	Stall, Stalled chan struct{}
}

// Upload is a file sent to Civitai.
type Upload struct {
	Mime string
	Data []byte
}

// Post is a post on Civitai, which is a draft until it is published.
type Post struct {
	Title, Detail string
	Published     bool
	Images        []map[string]any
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
	// An upload's address carries its own permission, and no key.
	if name, ok := strings.CutPrefix(r.URL.Path, "/uploads/"); ok {
		data, _ := io.ReadAll(r.Body)
		if f.FailUploads || r.Method != "PUT" || r.Header.Get("Authorization") != "" || int64(len(data)) != r.ContentLength {
			w.WriteHeader(403)
			return
		}
		f.Files[name] = Upload{r.Header.Get("Content-Type"), data}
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
		me := map[string]any{"id": 1, "username": "painter", "status": f.Status}
		if key == "other" {
			me["id"], me["username"] = 2, "sculptor"
		}
		if f.Scope > 0 {
			me["tokenScope"] = f.Scope
		}
		json.NewEncoder(w).Encode(me)
		return
	}
	if r.URL.Path == "/image-upload" {
		f.next++
		name := fmt.Sprintf("file-%d", f.next)
		json.NewEncoder(w).Encode(map[string]string{"id": name, "uploadURL": "http://" + r.Host + "/uploads/" + name + "?signature=private"})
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
	if strings.HasPrefix(procedure, "post.") {
		f.post(procedure, raw, answer, refuse)
		return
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

// fullAccess is a key's scope that may do everything, and see drafts.
const fullAccess = 33554431

func (f *Civitai) post(procedure string, raw []byte, answer func(any), refuse func(int)) {
	var body struct {
		JSON struct {
			ID            int64
			Title, Detail string
			Publish       bool
			PublishedAt   string
			DraftOnly     bool
			Images        []map[string]any
		}
		Meta struct{ Values map[string][]string }
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		refuse(400)
		return
	}
	in := body.JSON
	post := f.Posts[in.ID]
	sees := f.Scope == fullAccess
	switch procedure {
	case "post.createWithImages":
		how := f.Create
		f.Create = ""
		if how == "refuse" {
			refuse(400)
			return
		}
		if how == "never" {
			refuse(503)
			return
		}
		f.next++
		made := &Post{Title: in.Title, Detail: in.Detail, Published: in.Publish, Images: in.Images}
		if how == "part" {
			made.Images = made.Images[:len(made.Images)-1]
		}
		f.Posts[f.next] = made
		if how != "" {
			refuse(503)
			return
		}
		ids := []int64{}
		for i := range made.Images {
			ids = append(ids, int64(i+1))
		}
		answer(map[string]any{"id": f.next, "imageIds": ids})
	case "post.getInfinite":
		list := []map[string]any{}
		for id, each := range f.Posts {
			if each.Published == in.DraftOnly || !each.Published && !sees {
				continue
			}
			list = append(list, map[string]any{"id": id, "imageCount": len(each.Images), "images": each.Images})
		}
		answer(map[string]any{"items": list})
	case "post.get":
		if post == nil || !post.Published && !sees {
			refuse(404)
			return
		}
		var at any
		if post.Published {
			at = "2026-12-31T00:00:00.000Z"
		}
		answer(map[string]any{"id": in.ID, "publishedAt": at})
	case "post.update":
		// A date without its hint is words to Civitai, and a published post keeps its date.
		if post == nil || post.Published || in.PublishedAt == "" || !slices.Equal(body.Meta.Values["publishedAt"], []string{"Date"}) {
			refuse(400)
			return
		}
		post.Published = true
		answer(nil)
	case "post.delete":
		if post == nil {
			refuse(401)
			return
		}
		delete(f.Posts, in.ID)
		answer(nil)
	default:
		refuse(404)
	}
}
