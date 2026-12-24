package push

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const notFound = "Push device not found"

func (s *Service) key(w http.ResponseWriter, _ *http.Request, _ store.Account) {
	w.Header().Set("Cache-Control", "no-cache")
	plugin.JSON(w, 200, s.Key)
}

func (s *Service) devices(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	switch r.Method {
	case "GET":
		records, err := s.records.list(ctx, a.ID)
		if !plugin.Respond(w, err, notFound) {
			return
		}
		devices := make([]Device, 0, len(records))
		for _, record := range records {
			devices = append(devices, record.Device)
		}
		plugin.JSON(w, 200, struct {
			Devices []Device `json:"devices"`
		}{devices})
	case "POST":
		var form SubscribeRequest
		if !plugin.Decode(w, r, &form) {
			return
		}
		record, err := form.Record()
		if err != nil {
			plugin.Problem(w, 400, err.Error())
			return
		}
		result, err := s.records.save(ctx, a.ID, record)
		if errors.Is(err, ErrEndpointConflict) {
			plugin.Problem(w, 409, err.Error())
			return
		}
		if plugin.Respond(w, err, notFound) {
			plugin.JSON(w, 201, result)
		}
	case "DELETE":
		id := r.PathValue("id")
		if !ValidDeviceID(id) {
			plugin.Problem(w, 400, "Invalid Push device ID")
			return
		}
		if plugin.Respond(w, s.records.delete(ctx, a.ID, id), notFound) {
			w.WriteHeader(204)
		}
	}
}

func (s *Service) preferences(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var prefs Preferences
	var err error
	if r.Method == "PUT" {
		if !plugin.Decode(w, r, &prefs) {
			return
		}
		err = s.records.setPreferences(ctx, a.ID, prefs)
	} else {
		prefs, err = s.records.preferences(ctx, a.ID)
	}
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, 200, preferencesReply{prefs, defaultPreferences})
	}
}

// preferencesReply is the account's choices with the defaults, for Settings' Use Default.
type preferencesReply struct {
	Preferences
	Defaults Preferences `json:"defaults"`
}

// seen clears the app icon badge count once the user has seen their finished jobs.
func (s *Service) seen(w http.ResponseWriter, r *http.Request, a store.Account) {
	if plugin.Respond(w, s.records.clearUnread(r.Context(), a.ID), notFound) {
		w.WriteHeader(http.StatusNoContent)
	}
}
