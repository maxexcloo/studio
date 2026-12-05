package httpapi

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

// report dislikes an item and records the issue on it, which Taste and Dream read as a signal.
func (a API) report(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var form struct {
		Issue string `json:"issue"`
	}
	if !decode(w, r, &form) {
		return
	}
	issue, err := store.CleanIssue(form.Issue)
	if err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	item, err := a.DB.ReportMedia(r.Context(), session.Account.ID, n, issue)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.verdict", item)
		a.Events.Publish(session.Account.ID, "media.marked", item)
		send(w, http.StatusOK, item)
	}
}
