package media

import (
	"context"
	"errors"
	"log/slog"
	"mime"
	"net/http"
	"path"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// ImportError is a URL import refused for a reason the person can act on, with its HTTP status.
type ImportError struct {
	Status  int
	Message string
}

func (e ImportError) Error() string { return e.Message }

// ImportURL fetches a public image or video into the account's gallery as an import.
func (f *Files) ImportURL(ctx context.Context, account int64, raw string) (store.Media, error) {
	u, err := remote.ImportURL(raw)
	if err != nil {
		return store.Media{}, ImportError{400, err.Error()}
	}
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return store.Media{}, ImportError{400, "Invalid media URL"}
	}
	res, err := remote.PublicMediaClient.Do(req)
	if err != nil {
		return store.Media{}, ImportError{502, "Could not fetch the media URL"}
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.ContentLength > MaxUpload {
		return store.Media{}, ImportError{422, "The media URL did not return a supported file under 128 MiB"}
	}
	filename := path.Base(u.Path)
	if _, params, err := mime.ParseMediaType(res.Header.Get("Content-Disposition")); err == nil && params["filename"] != "" {
		filename = params["filename"]
	}
	item, err := f.Receive(ctx, http.MaxBytesReader(nil, res.Body, MaxUpload), account, filename, store.Origin{Kind: "import", Ref: u.String(), Detail: u.Hostname()})
	if errors.Is(err, ErrMediaType) || errors.Is(err, ErrThumbnail) {
		return store.Media{}, ImportError{422, "Studio could not import the media"}
	}
	if err != nil {
		slog.Error("import media URL", "error", err)
		return store.Media{}, ImportError{500, "Studio could not import the media"}
	}
	return item, nil
}
