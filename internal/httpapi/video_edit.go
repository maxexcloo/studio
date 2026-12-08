package httpapi

import (
	"errors"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
)

func (a API) videoEdit(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	var form struct {
		Edit string `json:"edit"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	switch form.Edit {
	case "reverse", "loop", "smooth", "slow":
	default:
		plugin.Problem(w, 400, "Unknown video edit")
		return
	}
	item, err := a.DB.Media(r.Context(), session.Account.ID, n)
	if !lookup(w, err) {
		return
	}
	if item.Kind != "video" || item.DeletedAt != nil {
		plugin.Problem(w, 422, "Select an available video")
		return
	}
	result, err := a.Media.EditVideo(r.Context(), item, form.Edit)
	switch {
	case errors.As(err, new(media.EditRefusal)):
		plugin.Problem(w, 422, err.Error())
	case errors.Is(err, media.ErrEditBusy):
		plugin.Problem(w, 409, err.Error())
	case err != nil:
		plugin.Internal(w, err)
	default:
		plugin.JSON(w, 201, result)
	}
}

// gif downloads one of the account's videos as a looping GIF.
func (a API) gif(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	// The whole record: the file's name and whether it is in the trash, beyond what files need.
	item, err := a.DB.Media(r.Context(), session.Account.ID, n)
	if !lookup(w, err) {
		return
	}
	if item.Kind != "video" || item.DeletedAt != nil {
		plugin.Problem(w, 422, "Only an available video downloads as a GIF")
		return
	}
	file, err := a.Media.GIF(r.Context(), item)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	defer file.Close()
	name := media.FileName(item)
	w.Header().Set("Content-Type", "image/gif")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": strings.TrimSuffix(name, filepath.Ext(name)) + ".gif"}))
	http.ServeContent(w, r, "", time.Time{}, file)
}
