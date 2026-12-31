package mediafiles

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/serving"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type videoEditForm struct {
	gallery.MediaID
	Edit string `json:"edit"`
}

func (a API) videoEdit(ctx context.Context, account accounts.Account, in videoEditForm) (items.Media, error) {
	result, err := a.Gallery.Actions.EditVideo(ctx, account.ID, in.ID, in.Edit)
	return result, editError(err)
}

type joinForm struct {
	IDs []int64 `json:"ids"`
}

// joinClips joins the account's videos in the order given; it goes on if the page leaves, as it may
// take minutes.
func (a API) joinClips(ctx context.Context, account accounts.Account, in joinForm) (items.Media, error) {
	joined, err := a.Media.JoinClips(context.WithoutCancel(ctx), account.ID, in.IDs, provenance.Origin{})
	return joined, editError(err)
}

func editError(err error) error {
	if _, ok := errors.AsType[media.EditRefusal](err); ok {
		err = plugin.Refuse(422, err.Error())
	} else if errors.Is(err, media.ErrEditBusy) {
		err = plugin.ConflictError(err.Error())
	}
	return gallery.Error(err)
}

// gif downloads one of the account's videos as a looping GIF.
func (a API) gif(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	n, ok := plugin.PathID(w, r, "id", "media")
	if !ok {
		return
	}
	// The whole record, for the file's name.
	item, err := a.DB.Items.Media(r.Context(), account.ID, n)
	if !core.Lookup(w, err) {
		return
	}
	if item.Kind != "video" {
		plugin.Problem(w, 422, "Only an available video downloads as a GIF")
		return
	}
	// The browser asks again each time, as the name it saves under follows the video's title.
	name := media.FileName(item)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("Vary", "Cookie")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": strings.TrimSuffix(name, filepath.Ext(name)) + ".gif"}))
	if serving.NotModified(w, r, `"`+filepath.Base(item.Path)+`.gif"`) {
		return
	}
	file, err := a.Media.GIF(r.Context(), item)
	if err != nil {
		serving.Uncached(w)
		plugin.Internal(w, err)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "image/gif")
	http.ServeContent(w, r, "", time.Time{}, file)
}
