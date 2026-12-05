package httpapi

import (
	"crypto/rand"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) ingest(r *http.Request, body io.ReadCloser, owner int64, filename, source string) (store.Media, error) {
	input, err := media.Upload(body, owner, filename, source)
	if err != nil {
		return store.Media{}, err
	}
	return a.Media.Ingest(r.Context(), rand.Text(), input)
}

type uploadResult struct {
	Name  string       `json:"name"`
	Media *store.Media `json:"media,omitempty"`
	Error string       `json:"error,omitempty"`
}

func (a API) receiveUploads(w http.ResponseWriter, r *http.Request, account int64) ([]uploadResult, bool) {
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
		item, err := a.ingest(r, http.MaxBytesReader(w, part, media.MaxUpload), account, filename, "upload")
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
	results, ok := a.receiveUploads(w, r, session.Account.ID)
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
	u, err := remote.ImportURL(form.URL)
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), "GET", u.String(), nil)
	if err != nil {
		problem(w, 400, "Invalid media URL")
		return
	}
	client := a.ImportClient
	if client == nil {
		client = remote.PublicMediaClient()
		defer client.CloseIdleConnections()
	}
	res, err := client.Do(req)
	if err != nil {
		problem(w, 502, "Could not fetch the media URL")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.ContentLength > media.MaxUpload {
		problem(w, 422, "The media URL did not return a supported file under 128 MiB")
		return
	}
	filename := path.Base(u.Path)
	if _, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition")); err == nil && params["filename"] != "" {
		filename = params["filename"]
	}
	item, err := a.ingest(r, http.MaxBytesReader(w, res.Body, media.MaxUpload), session.Account.ID, filename, "import")
	if err != nil {
		problem(w, 422, "Studio could not import the media")
		return
	}
	send(w, 201, item)
}

func (a API) shareTarget(w http.ResponseWriter, r *http.Request, session auth.Session) {
	results, ok := a.receiveUploads(w, r, session.Account.ID)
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
