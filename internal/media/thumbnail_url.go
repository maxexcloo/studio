package media

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

var ErrLargeThumbnail = errors.New("thumbnail is too large")

func (f *Files) ThumbnailURL(item items.Media, limit int64) (string, error) {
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
func (f *Files) ThumbnailJPEG(ctx context.Context, item items.Media) (string, error) {
	return f.jpegURL(ctx, item, true)
}

// PictureJPEG is an item's own picture as a JPEG data URL, its long edge at most edge, for a model
// that must see more than a thumbnail shows.
func (f *Files) PictureJPEG(ctx context.Context, item items.Media, edge int) (string, error) {
	return f.jpegURL(ctx, item, false, "-vf", fmt.Sprintf("scale=w='min(%d,iw)':h='min(%[1]d,ih)':force_original_aspect_ratio=decrease", edge))
}

func (f *Files) jpegURL(ctx context.Context, item items.Media, thumb bool, filter ...string) (string, error) {
	file, err := f.Open(item, thumb)
	if err != nil {
		return "", err
	}
	defer file.Close()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-i", file.Name(), "-frames:v", "1", "-filter_threads", "1"}, filter...)
	data, err := exec.CommandContext(ctx, "ffmpeg", append(args, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-")...).Output()
	if err != nil {
		return "", err
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data), nil
}

func webpURL(data []byte) string {
	return "data:image/webp;base64," + base64.StdEncoding.EncodeToString(data)
}

// LastFrameURL is the frame a clip ends on, which what continues it opens on.
func (f *Files) LastFrameURL(ctx context.Context, item items.Media, limit int) (string, error) {
	data, err := f.Frame(ctx, item, -1)
	if err != nil {
		return "", err
	}
	if len(data) > limit {
		return "", ErrLargeThumbnail
	}
	return webpURL(data), nil
}

// SampleFramesURL reads up to count evenly-spaced frames from a video as WebP data URLs, falling
// back to its thumbnail when the clip has no duration or frame extraction fails.
func (f *Files) SampleFramesURL(ctx context.Context, item items.Media, count, limit int) ([]string, error) {
	if item.Kind == "video" && count > 1 && item.Duration > 0 {
		n := count
		if item.Duration <= 1.5 {
			n = 2
		}
		var frames []string
		for i := range n {
			sec := -1.0
			if i == 0 {
				sec = 0
			} else if i < n-1 {
				sec = item.Duration * float64(i) / float64(n-1)
			}
			data, err := f.Frame(ctx, item, sec)
			if err != nil || len(data) == 0 || len(data) > limit {
				continue
			}
			frames = append(frames, webpURL(data))
		}
		if len(frames) > 0 {
			return frames, nil
		}
	}
	thumb, err := f.ThumbnailURL(item, int64(limit))
	if err != nil {
		return nil, err
	}
	return []string{thumb}, nil
}
