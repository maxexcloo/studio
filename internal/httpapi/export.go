package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) export(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form mediaSelection
	if r.Method == "GET" {
		for _, value := range strings.Split(r.URL.Query().Get("ids"), ",") {
			id, err := strconv.ParseInt(value, 10, 64)
			if err != nil {
				problem(w, 400, "Invalid export selection")
				return
			}
			form.IDs = append(form.IDs, id)
		}
	} else if !decode(w, r, &form) {
		return
	}
	if !selection(form.IDs) {
		problem(w, 400, "Choose up to 100 unique media IDs")
		return
	}
	items := make([]store.Media, 0, len(form.IDs))
	for _, id := range form.IDs {
		m, err := a.DB.Media(r.Context(), session.Account.ID, id)
		if !lookup(w, err) {
			return
		}
		if m.DeletedAt != nil || m.Hidden {
			problem(w, 404, "Item not found")
			return
		}
		items = append(items, m)
	}
	a.Media.Export(r.Context(), w, items)
}
