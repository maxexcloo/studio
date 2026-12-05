package httpapi

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

const maxUpload = 128 << 20

var errMediaType = errors.New("Studio accepts images and videos")

func (a API) ingest(r *http.Request, input io.ReadCloser, owner int64, filename, source string) (store.Media, error) {
	body := bufio.NewReaderSize(input, 65536)
	head, _ := body.Peek(512)
	format := strings.Split(http.DetectContentType(head), ";")[0]
	switch {
	case len(head) > 12 && string(head[4:8]) == "ftyp" && strings.Contains(string(head[8:min(32, len(head))]), "avif"):
		format = "image/avif"
	case len(head) > 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}):
		format = "video/webm"
	case len(head) > 12 && string(head[4:8]) == "ftyp" && format == "application/octet-stream":
		format = "video/mp4"
	}
	kind, _, _ := strings.Cut(format, "/")
	if kind != "image" && kind != "video" {
		input.Close()
		return store.Media{}, errMediaType
	}
	var width, height int
	if kind == "image" {
		peek, _ := body.Peek(body.Size())
		if dims, _, err := image.DecodeConfig(bytes.NewReader(peek)); err == nil {
			width, height = dims.Width, dims.Height
		}
	}
	title := strings.TrimSpace(strings.ToValidUTF8(path.Base(strings.ReplaceAll(filename, "\\", "/")), ""))
	if title == "." || title == "/" {
		title = ""
	}
	if len(title) > 240 {
		title = string([]rune(title)[:min(120, len([]rune(title)))])
	}
	record := store.Media{AccountID: owner, Kind: kind, MIME: format, Params: []byte("{}"), Title: title,
		Width: width, Height: height, Source: source}
	return a.Media.Ingest(r.Context(), rand.Text(), media.Input{Record: record, Body: readCloser{Reader: body, Closer: input}})
}

type readCloser struct {
	io.Reader
	io.Closer
}

type uploadResult struct {
	Name  string       `json:"name"`
	Media *store.Media `json:"media,omitempty"`
	Error string       `json:"error,omitempty"`
}

func (a API) receiveUploads(w http.ResponseWriter, r *http.Request, account int64) ([]uploadResult, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4*maxUpload)
	multi, err := r.MultipartReader()
	if err != nil {
		problem(w, 400, "Send files as multipart form data")
		return nil, false
	}
	results := []uploadResult{}
	for len(results) < 16 {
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
		item, err := a.ingest(r, http.MaxBytesReader(w, part, maxUpload), account, filename, "upload")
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
	if res.StatusCode != 200 || res.ContentLength > maxUpload {
		problem(w, 422, "The media URL did not return a supported file under 128 MiB")
		return
	}
	filename := path.Base(u.Path)
	if _, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition")); err == nil && params["filename"] != "" {
		filename = params["filename"]
	}
	item, err := a.ingest(r, http.MaxBytesReader(w, res.Body, maxUpload), session.Account.ID, filename, "import")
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
