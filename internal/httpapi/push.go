package httpapi

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/push"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) pushKey(w http.ResponseWriter, r *http.Request, _ auth.Session) {
	w.Header().Set("Cache-Control", "no-cache")
	send(w, 200, a.Push.Key)
}

func (a API) pushDevices(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	switch r.Method {
	case "GET":
		records, err := a.DB.PushSubscriptions(ctx, account)
		if !lookup(w, err) {
			return
		}
		devices := make([]store.PushDevice, 0, len(records))
		for _, record := range records {
			devices = append(devices, record.PushDevice)
		}
		send(w, 200, struct {
			Devices     []store.PushDevice `json:"devices"`
			APNSEnabled bool               `json:"apnsEnabled"`
		}{devices, a.Push.APNSEnabled()})
	case "POST":
		var form push.SubscribeRequest
		if !decode(w, r, &form) {
			return
		}
		record, err := form.Record()
		if err != nil {
			problem(w, 400, err.Error())
			return
		}
		a.savePush(w, r, account, record)
	case "DELETE":
		id := r.PathValue("id")
		if !push.ValidDeviceID(id) {
			problem(w, 400, "Invalid Push device ID")
			return
		}
		if lookup(w, a.DB.DeletePushSubscription(ctx, account, id)) {
			w.WriteHeader(204)
		}
	}
}

func (a API) pushPreferences(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, account := r.Context(), session.Account.ID
	var prefs store.PushPreferences
	var err error
	if r.Method == "PUT" {
		if !decode(w, r, &prefs) {
			return
		}
		err = a.DB.SetPushPreferences(ctx, account, prefs)
	} else {
		prefs, err = a.DB.PushPreferences(ctx, account)
	}
	if lookup(w, err) {
		send(w, 200, prefs)
	}
}

// pushSeen clears the app icon badge count once the user has seen their finished jobs.
func (a API) pushSeen(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if lookup(w, a.DB.ClearPushUnread(r.Context(), session.Account.ID)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) registerAPNS(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if !a.Push.APNSEnabled() {
		problem(w, 503, "Apple Push is unavailable")
		return
	}
	var form push.APNSSubscribeRequest
	if !decode(w, r, &form) {
		return
	}
	record, err := form.Record()
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	a.savePush(w, r, session.Account.ID, record)
}

func (a API) savePush(w http.ResponseWriter, r *http.Request, account int64, record store.PushSubscription) {
	result, err := a.DB.SavePushSubscription(r.Context(), account, record)
	if errors.Is(err, store.ErrPushEndpointConflict) {
		problem(w, 409, err.Error())
		return
	}
	if lookup(w, err) {
		send(w, 201, result)
	}
}
