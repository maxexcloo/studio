package media

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// ImportError is a URL import refused for a reason the person can act on, with its HTTP status.
type ImportError struct {
	Status  int
	Message string
}

func (e ImportError) Error() string { return e.Message }

var errTooLarge = ImportError{422, "The media is over 128 MiB"}

// Fetch opens remote media to import with client, refusing a reply that isn't OK or runs past
// MaxUpload, with the file name the reply gives, else the URL's.
func Fetch(ctx context.Context, client *http.Client, raw string) (io.ReadCloser, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, "", ImportError{400, "Invalid media URL"}
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, "", ImportError{502, "Could not fetch the media"}
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, "", ImportError{502, "Could not fetch the media"}
	}
	if res.ContentLength > MaxUpload {
		res.Body.Close()
		return nil, "", errTooLarge
	}
	filename := path.Base(req.URL.Path)
	if res.Request != nil && res.Request.URL != nil {
		filename = path.Base(res.Request.URL.Path)
	}
	if _, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition")); err == nil && params["filename"] != "" {
		filename = params["filename"]
	}
	return readCloser{&limited{res.Body, MaxUpload}, res.Body}, filename, nil
}

// limited fails a read past its remaining bytes.
type limited struct {
	r         io.Reader
	remaining int64
}

func (l *limited) Read(p []byte) (int, error) {
	n, err := l.r.Read(p[:min(int64(len(p)), l.remaining+1)])
	l.remaining -= int64(n)
	if l.remaining < 0 {
		return 0, errTooLarge
	}
	return n, err
}

// ImportURL fetches a public image or video into the account's gallery as an import.
func (f *Files) ImportURL(ctx context.Context, account int64, raw string) (items.Media, error) {
	u, err := remote.ImportURL(raw)
	if err != nil {
		return items.Media{}, ImportError{400, err.Error()}
	}
	body, filename, err := Fetch(ctx, f.Public, u.String())
	if err != nil {
		return items.Media{}, err
	}
	item, err := f.Receive(ctx, body, account, filename, provenance.Origin{Kind: "import", Ref: u.String(), Detail: u.Hostname()})
	if refused, ok := errors.AsType[ImportError](err); ok {
		return items.Media{}, refused
	}
	if errors.Is(err, ErrMediaType) || errors.Is(err, ErrThumbnail) {
		return items.Media{}, ImportError{422, "Studio could not import the media"}
	}
	if err != nil {
		slog.Error("import media URL", "error", err)
		return items.Media{}, ImportError{500, "Studio could not import the media"}
	}
	return item, nil
}
