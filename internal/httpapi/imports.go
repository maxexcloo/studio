package httpapi

import (
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

type uploadResult struct {
	Name  string       `json:"name"`
	Media *store.Media `json:"media,omitempty"`
	Error string       `json:"error,omitempty"`
}

func (a API) receiveUploads(w http.ResponseWriter, r *http.Request, account int64, origin string) ([]uploadResult, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4*media.MaxUpload)
	multi, err := r.MultipartReader()
	if err != nil {
		problem(w, 400, "Send files as multipart form data")
		return nil, false
	}
	results := []uploadResult{}
	for {
		part, err := multi.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			problem(w, 400, "Studio could not read the upload")
			return nil, false
		}
		filename := part.FileName()
		if filename == "" {
			part.Close()
			continue
		}
		if len(results) == 16 {
			problem(w, 413, "Send at most 16 files at once")
			return nil, false
		}
		item, err := a.Media.Receive(r.Context(), http.MaxBytesReader(w, part, media.MaxUpload), account, filename, store.Origin{Kind: origin})
		row := uploadResult{Name: filename}
		if err != nil {
			row.Error = "Studio could not import this file"
		} else {
			row.Media = &item
		}
		results = append(results, row)
	}
	if len(results) == 0 {
		problem(w, 400, "Send at least one image or video")
		return nil, false
	}
	return results, true
}

func (a API) uploadMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, ok := a.receiveUploads(w, r, session.Account.ID, "upload")
	if ok {
		send(w, 201, results)
	}
}

func (a API) importURL(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		URL string `json:"url"`
	}
	if !decode(w, r, &form) {
		return
	}
	item, err := a.Media.ImportURL(r.Context(), session.Account.ID, form.URL)
	var refused media.ImportError
	if errors.As(err, &refused) {
		problem(w, refused.Status, refused.Message)
		return
	}
	if lookup(w, err) {
		send(w, 201, item)
	}
}

func (a API) shareTarget(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, ok := a.receiveUploads(w, r, session.Account.ID, "share")
	if !ok {
		return
	}
	for _, result := range results {
		if result.Media != nil {
			http.Redirect(w, r, "/media/"+strconv.FormatInt(result.Media.ID, 10), 303)
			return
		}
	}
	problem(w, 422, "Studio could not import the shared files")
}
