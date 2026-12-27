package httpapi

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type videoEditForm struct {
	mediaID
	Edit string `json:"edit"`
}

func (a API) videoEdit(ctx context.Context, account store.Account, in videoEditForm) (store.Media, error) {
	switch in.Edit {
	case "reverse", "loop", "smooth", "slow":
	default:
		return store.Media{}, plugin.ToolError{Message: "Unknown video edit"}
	}
	item, err := a.DB.Media(ctx, account.ID, in.ID)
	if err != nil {
		return store.Media{}, itemError(err)
	}
	if item.Kind != "video" {
		return store.Media{}, plugin.Refuse(422, "Select an available video")
	}
	result, err := a.Media.EditVideo(ctx, item, in.Edit)
	return result, editError(err)
}

type joinForm struct {
	IDs []int64 `json:"ids"`
}

// joinClips joins the account's videos in the order given; it goes on if the page leaves, as it may
// take minutes.
func (a API) joinClips(ctx context.Context, account store.Account, in joinForm) (store.Media, error) {
	joined, err := a.Media.JoinClips(context.WithoutCancel(ctx), account.ID, in.IDs, store.Origin{})
	return joined, editError(err)
}

func editError(err error) error {
	if _, ok := errors.AsType[media.EditRefusal](err); ok {
		err = plugin.Refuse(422, err.Error())
	} else if errors.Is(err, media.ErrEditBusy) {
		err = plugin.ConflictError(err.Error())
	}
	return itemError(err)
}

// gif downloads one of the account's videos as a looping GIF.
func (a API) gif(w http.ResponseWriter, r *http.Request, account store.Account) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	// The whole record, for the file's name.
	item, err := a.DB.Media(r.Context(), account.ID, n)
	if !lookup(w, err) {
		return
	}
	if item.Kind != "video" {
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
