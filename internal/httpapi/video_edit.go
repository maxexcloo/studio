package httpapi

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
)

func (a API) videoEdit(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var form struct {
		Edit string `json:"edit"`
	}
	if !decode(w, r, &form) {
		return
	}
	switch form.Edit {
	case "reverse", "loop", "smooth", "slow":
	default:
		problem(w, 400, "Unknown video edit")
		return
	}
	item, err := a.DB.Media(r.Context(), session.Account.ID, n)
	if !lookup(w, err) {
		return
	}
	if item.Kind != "video" || item.DeletedAt != nil {
		problem(w, 422, "Select an available video")
		return
	}
	result, err := a.Media.EditVideo(r.Context(), item, form.Edit)
	if err != nil {
		problem(w, 422, err.Error())
		return
	}
	send(w, 201, result)
}
