package media

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os/exec"
	"time"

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

// ThumbnailJPEG is an item's thumbnail as ThumbnailURL's, in JPEG for a cloud model that reads no
// WebP.
func (f *Files) ThumbnailJPEG(ctx context.Context, item store.Media) (string, error) {
	file, err := f.Open(item, true)
	if err != nil {
		return "", err
	}
	defer file.Close()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-i", file.Name(), "-frames:v", "1", "-filter_threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-")
	data, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data), nil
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
