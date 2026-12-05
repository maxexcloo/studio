package httpapi

import (
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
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
	form.Issue = strings.TrimSpace(form.Issue)
	if form.Issue == "" || len(form.Issue) > 4096 {
		problem(w, http.StatusBadRequest, "Describe the issue in under 4 KiB")
		return
	}
	item, err := a.DB.ReportMedia(r.Context(), session.Account.ID, n, form.Issue)
	if lookup(w, err) {
		a.Events.Publish(session.Account.ID, "media.verdict", item)
		a.Events.Publish(session.Account.ID, "media.marked", item)
		send(w, http.StatusOK, item)
	}
}
