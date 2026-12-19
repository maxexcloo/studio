package httpapi

import (
	"crypto/rand"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	maxProblemBatch  = 50
	maxProblemNote   = 1000
	maxProblemScreen = 120
	maxProblemRoute  = 512
	maxProblemBuild  = 120
	maxProblemDevice = 200
	maxProblemTarget = 200
)

func (a API) submitProblems(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Screen string                     `json:"screen,omitempty"`
		Route  string                     `json:"route,omitempty"`
		Build  string                     `json:"build,omitempty"`
		Device string                     `json:"device,omitempty"`
		Note   string                     `json:"note,omitempty"`
		Target string                     `json:"target,omitempty"`
		Items  []store.ProblemEntry `json:"items,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	var items []store.ProblemEntry
	var batchID string
	switch {
	case len(form.Items) > 0:
		if len(form.Items) > maxProblemBatch {
			plugin.Problem(w, http.StatusBadRequest, "Submit at most 50 problem reports at a time")
			return
		}
		items = form.Items
		if len(items) > 1 {
			batchID = rand.Text()
		}
	case form.Items != nil:
		plugin.Problem(w, http.StatusBadRequest, "Provide at least one problem report")
		return
	default:
		items = []store.ProblemEntry{{
			Screen: form.Screen,
			Route:  form.Route,
			Build:  form.Build,
			Device: form.Device,
			Note:   form.Note,
			Target: form.Target,
		}}
	}
	for i := range items {
		item := &items[i]
		item.Screen = strings.TrimSpace(item.Screen)
		item.Route = strings.TrimSpace(item.Route)
		item.Build = strings.TrimSpace(item.Build)
		if item.Build == "" {
			item.Build = a.Version
		}
		item.Device = strings.TrimSpace(item.Device)
		item.Note = strings.TrimSpace(item.Note)
		item.Target = strings.TrimSpace(item.Target)
		if item.Note == "" {
			plugin.Problem(w, http.StatusBadRequest, "Describe the problem")
			return
		}
		if utf8.RuneCountInString(item.Note) > maxProblemNote {
			plugin.Problem(w, http.StatusBadRequest, "Keep each note under 1,000 characters")
			return
		}
		if utf8.RuneCountInString(item.Screen) > maxProblemScreen ||
			utf8.RuneCountInString(item.Route) > maxProblemRoute ||
			utf8.RuneCountInString(item.Build) > maxProblemBuild ||
			utf8.RuneCountInString(item.Device) > maxProblemDevice ||
			utf8.RuneCountInString(item.Target) > maxProblemTarget {
			plugin.Problem(w, http.StatusBadRequest, "Problem report field is too long")
			return
		}
	}
	saved, err := a.DB.AddProblemReports(r.Context(), session.Account.ID, batchID, items)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusCreated, saved)
	}
}

func (a API) listProblems(w http.ResponseWriter, r *http.Request, session auth.Session) {
	items, err := a.DB.ProblemReports(r.Context(), session.Account.ID)
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, items)
	}
}

func (a API) deleteProblem(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	id, ok := plugin.PathID(w, r, "id", "problem report")
	if !ok {
		return
	}
	if adminResult(w, a.DB.DeleteProblemReport(r.Context(), session.Account.ID, id)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) clearProblems(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if adminResult(w, a.DB.ClearProblemReports(r.Context(), session.Account.ID)) {
		w.WriteHeader(http.StatusNoContent)
	}
}
