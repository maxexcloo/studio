package media

import (
	"context"
	"encoding/base64"
	"errors"
	"io"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrLargeThumbnail = errors.New("thumbnail is too large")

func (f *Files) ThumbnailURL(item store.Media, limit int64) (string, error) {
	file, err := f.Open(item, true)
	if err != nil {
		return "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return "", err
	}
	if int64(len(data)) > limit {
		return "", ErrLargeThumbnail
	}
	return webpURL(data), nil
}

func webpURL(data []byte) string {
	return "data:image/webp;base64," + base64.StdEncoding.EncodeToString(data)
}

// LastFrameURL is the frame a clip ends on, which what continues it opens on.
func (f *Files) LastFrameURL(ctx context.Context, item store.Media, limit int) (string, error) {
	data, err := f.Frame(ctx, item, -1)
	if err != nil {
		return "", err
	}
	if len(data) > limit {
		return "", ErrLargeThumbnail
	}
	return webpURL(data), nil
}
