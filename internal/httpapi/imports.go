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

// uploadProblem is why an upload request as a whole failed, for the caller to report its own way.
type uploadProblem struct {
	status  int
	message string
}

func (a API) receiveUploads(w http.ResponseWriter, r *http.Request, account int64, origin string) ([]uploadResult, *uploadProblem) {
	r.Body = http.MaxBytesReader(w, r.Body, 4*media.MaxUpload)
	multi, err := r.MultipartReader()
	if err != nil {
		return nil, &uploadProblem{400, "Send files as multipart form data"}
	}
	results := []uploadResult{}
	for {
		part, err := multi.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, &uploadProblem{400, "Studio could not read the upload"}
		}
		filename := part.FileName()
		if filename == "" {
			part.Close()
			continue
		}
		if len(results) == 16 {
			return nil, &uploadProblem{413, "Send at most 16 files at once"}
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
		return nil, &uploadProblem{400, "Send at least one image or video"}
	}
	return results, nil
}

func (a API) uploadMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, failed := a.receiveUploads(w, r, session.Account.ID, "upload")
	if failed != nil {
		problem(w, failed.status, failed.message)
		return
	}
	send(w, 201, results)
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

// shareTarget takes files shared into the installed app and opens the composer with the first,
// or tells the gallery the share failed.
func (a API) shareTarget(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, _ := a.receiveUploads(w, r, session.Account.ID, "share")
	for _, result := range results {
		if result.Media != nil {
			http.Redirect(w, r, "/images?compose=1&shared="+strconv.FormatInt(result.Media.ID, 10), http.StatusSeeOther)
			return
		}
	}
	http.Redirect(w, r, "/images?shareFailed=1", http.StatusSeeOther)
}
