package httpapi

import (
	"cmp"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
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

// receiveUploads stores the files of a multipart upload. It reads every part before storing any,
// so a request over the limit stores nothing, and gives large uploads longer than the server's
// usual read deadline.
func (a API) receiveUploads(w http.ResponseWriter, r *http.Request, account int64, origin string) ([]uploadResult, *uploadProblem) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, 4*media.MaxUpload)
	multi, err := r.MultipartReader()
	if err != nil {
		return nil, &uploadProblem{400, "Send files as multipart form data"}
	}
	scratch, err := a.Media.Scratch()
	if err != nil {
		return nil, &uploadProblem{500, "Studio could not store the upload"}
	}
	defer os.RemoveAll(scratch)
	type part struct{ name, path, problem string }
	var parts []part
	for {
		next, err := multi.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, &uploadProblem{400, "Studio could not read the upload"}
		}
		filename := next.FileName()
		if filename == "" {
			next.Close()
			continue
		}
		if len(parts) == 16 {
			return nil, &uploadProblem{413, "Send at most 16 files at once"}
		}
		staged := part{name: filename, path: filepath.Join(scratch, strconv.Itoa(len(parts)))}
		if err := saveTo(staged.path, http.MaxBytesReader(nil, next, media.MaxUpload)); err != nil {
			// The file is too large or unreadable; the others still import.
			staged.problem = "Studio could not import this file"
			if _, large := errors.AsType[*http.MaxBytesError](err); large {
				staged.problem = "File is too large"
			}
		}
		parts = append(parts, staged)
	}
	if len(parts) == 0 {
		return nil, &uploadProblem{400, "Send at least one image or video"}
	}
	results := make([]uploadResult, 0, len(parts))
	for _, staged := range parts {
		row := uploadResult{Name: staged.name, Error: staged.problem}
		if row.Error == "" {
			row.Error = "Studio could not import this file"
			if file, err := os.Open(staged.path); err == nil {
				item, err := a.Media.Receive(r.Context(), file, account, staged.name, store.Origin{Kind: origin})
				if err == nil {
					row.Media, row.Error = &item, ""
				} else if errors.Is(err, media.ErrMediaType) {
					row.Error = "Not an image, video or audio file"
				}
			}
		}
		results = append(results, row)
	}
	return results, nil
}

func saveTo(path string, body io.Reader) error {
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, body)
	return errors.Join(err, file.Close())
}

func (a API) uploadMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, failed := a.receiveUploads(w, r, session.Account.ID, "upload")
	if failed != nil {
		plugin.Problem(w, failed.status, failed.message)
		return
	}
	plugin.JSON(w, 201, results)
}

func (a API) importURL(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		URL string `json:"url"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	item, err := a.Media.ImportURL(r.Context(), session.Account.ID, form.URL)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		plugin.Problem(w, refused.Status, refused.Message)
		return
	}
	if lookup(w, err) {
		plugin.JSON(w, 201, item)
	}
}

// shareTarget takes files shared into the installed app and opens the composer with the first,
// or with why the share failed. A signed-out share lands on the gallery's sign-in.
func (a API) shareTarget(w http.ResponseWriter, r *http.Request) {
	session, err := a.Auth.Authenticate(w, r)
	if errors.Is(err, sql.ErrNoRows) {
		http.Redirect(w, r, "/images", http.StatusSeeOther)
		return
	}
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	results, problem := a.receiveUploads(w, r, session.Account.ID, "share")
	reason := "Share a picture or video"
	if problem != nil {
		reason = problem.message
	}
	for _, result := range results {
		if result.Media != nil {
			http.Redirect(w, r, "/create?shared="+strconv.FormatInt(result.Media.ID, 10), http.StatusSeeOther)
			return
		}
		reason = cmp.Or(result.Error, reason)
	}
	http.Redirect(w, r, "/create?shareFailed="+url.QueryEscape(reason), http.StatusSeeOther)
}
