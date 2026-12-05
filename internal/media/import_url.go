package media

import (
	"context"
	"crypto/rand"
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
	input, err := Upload(http.MaxBytesReader(nil, res.Body, MaxUpload), account, filename, "import")
	if err == nil {
		var item store.Media
		if item, err = f.Ingest(ctx, rand.Text(), input); err == nil {
			return item, nil
		}
	}
	return store.Media{}, ImportError{422, "Studio could not import the media"}
}
