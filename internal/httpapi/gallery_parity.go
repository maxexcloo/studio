package httpapi

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func validReview(state string) bool {
	return state == "pending" || state == "reviewed" || state == "reported"
}

func galleryOwner(w http.ResponseWriter, r *http.Request, session auth.Session) (int64, bool) {
	owner := session.Account.ID
	if raw := r.URL.Query().Get("owner"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			problem(w, 400, "Invalid gallery owner")
			return 0, false
		}
		if id != owner && session.Account.Role != store.Administrator {
			problem(w, 403, "Administrator access required")
			return 0, false
		}
		owner = id
	}
	return owner, true
}

func (a API) timeline(w http.ResponseWriter, r *http.Request, session auth.Session) {
	filter, err := parseGallery(r.URL.Query())
	if err != nil {
		problem(w, 400, "Invalid gallery filter")
		return
	}
	owner, ok := galleryOwner(w, r, session)
	if !ok {
		return
	}
	buckets, err := a.DB.Timeline(r.Context(), owner, filter)
	if lookup(w, err) {
		send(w, 200, buckets)
	}
}

func (a API) owners(w http.ResponseWriter, r *http.Request, session auth.Session) {
	owners, err := a.DB.GalleryOwners(r.Context(), session.Account.ID)
	if adminResult(w, err) {
		send(w, 200, owners)
	}
}

func (a API) markMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var marks store.MediaMarks
	if !decode(w, r, &marks) {
		return
	}
	if marks.Review != nil && !validReview(*marks.Review) || marks.ReviewNote != nil && len(*marks.ReviewNote) > 4096 {
		problem(w, 400, "Supply a valid review state and a note under 4 KiB")
		return
	}
	m, err := a.DB.MarkMedia(r.Context(), session.Account.ID, n, marks)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.marked", m)
		send(w, 200, m)
	}
}

type mediaSelection struct {
	IDs []int64 `json:"ids"`
}

type bulkResult struct {
	ID    int64  `json:"id"`
	Error string `json:"error,omitempty"`
}

func (a API) bulkMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		Action string `json:"action"`
	}
	if !decode(w, r, &form) {
		return
	}
	if !store.ValidSelection(form.IDs) || !slices.Contains([]string{"trash", "restore", "purge", "like", "dislike", "neutral", "reference"}, form.Action) {
		problem(w, 400, "Choose up to 100 unique media IDs and a bulk action")
		return
	}
	ctx, account := r.Context(), session.Account.ID
	results := make([]bulkResult, 0, len(form.IDs))
	for _, id := range form.IDs {
		item := bulkResult{ID: id}
		var err error
		switch form.Action {
		case "trash":
			err = a.Media.Trash(ctx, account, id)
		case "restore":
			_, err = a.Media.Restore(ctx, account, id)
		case "purge":
			err = a.Media.Purge(ctx, account, id, time.Now().UnixMilli())
		case "like", "dislike", "neutral":
			var m store.Media
			if m, err = a.DB.Verdict(ctx, account, id, &form.Action); err == nil {
				a.Events.Publish(account, "media.verdict", m)
			}
		case "reference":
			var m store.Media
			if m, err = a.DB.Media(ctx, account, id); err == nil && m.Kind != "image" {
				item.Error = "Choose an image as a reference"
				break
			}
			if m, err = a.DB.AddReference(ctx, account, id); err == nil {
				a.Events.Publish(account, "reference.saved", m)
			}
		}
		switch {
		case item.Error != "":
		case errors.Is(err, sql.ErrNoRows):
			item.Error = "Item not found"
		case err != nil:
			item.Error = "Studio could not update this item"
		}
		results = append(results, item)
	}
	send(w, 200, results)
}

func (a API) collections(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	key := r.PathValue("collection")
	switch r.Method {
	case "GET":
		rows, err := a.DB.Collections(ctx, account)
		if lookup(w, err) {
			send(w, 200, rows)
		}
	case "DELETE":
		if lookup(w, a.DB.DeleteCollection(ctx, account, key)) {
			a.Events.Publish(account, "gallery.collection.deleted", map[string]string{"id": key})
			w.WriteHeader(204)
		}
	default:
		var form struct {
			Name     string   `json:"name"`
			MediaIDs *[]int64 `json:"mediaIds,omitempty"`
		}
		if !decode(w, r, &form) {
			return
		}
		form.Name = strings.TrimSpace(form.Name)
		if form.Name == "" || len(form.Name) > 120 || len(key) > 128 ||
			form.MediaIDs != nil && len(*form.MediaIDs) > 0 && !store.ValidSelection(*form.MediaIDs) {
			problem(w, 400, "Provide a collection name and up to 100 unique media IDs")
			return
		}
		if key == "" {
			key = rand.Text()
		}
		row, err := a.DB.SaveCollection(ctx, account, store.Collection{ID: key, Name: form.Name}, form.MediaIDs)
		if lookup(w, err) {
			a.Events.Publish(account, "gallery.collection.saved", row)
			send(w, 200, row)
		}
	}
}
