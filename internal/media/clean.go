package media

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os/exec"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

// cleanSuffix names the copy of an original without the metadata in its file, made when it is first
// shared for a file StripMetadata can't read.
const cleanSuffix = ".clean"

// ErrNoClean says a file's metadata can't be removed, so the file isn't shared.
var ErrNoClean = errors.New("Studio could not remove this file's metadata")

// Clean opens an item's file without its metadata, and names the copy's MIME type.
func (f *Files) Clean(ctx context.Context, item items.Media) (io.ReadSeekCloser, string, error) {
	file, err := f.Open(item, false)
	if err != nil {
		return nil, "", err
	}
	var head [512]byte
	n, _ := file.ReadAt(head[:], 0)
	switch http.DetectContentType(head[:n]) {
	case "image/gif", "image/jpeg", "image/png", "image/webp":
		content, _ := StripMetadata(file)
		return struct {
			io.ReadSeeker
			io.Closer
		}{content, file}, item.MIME, nil
	}
	file.Close()
	if err := f.makeDisplay(ctx, item, cleanSuffix, true); err != nil {
		return nil, "", err
	}
	copied, err := f.dir.Open(item.Path + cleanSuffix)
	if err != nil {
		return nil, "", err
	}
	if item.Kind == "image" {
		return copied, "image/webp", nil
	}
	return copied, item.MIME, nil
}

// muxers name ffmpeg's muxer for each video and audio type Studio stores.
var muxers = map[string]string{
	"audio/aac": "adts", "audio/aiff": "aiff", "audio/flac": "flac", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/ogg": "ogg",
	"audio/wav": "wav", "audio/wave": "wav",
	"video/avi": "avi", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
}

// clean copies a file's picture and sound as they are into a new file without its metadata, chapters
// and other tracks. An image, such as an AVIF, whose turn ffmpeg doesn't copy, is encoded again as
// WebP.
func clean(ctx context.Context, mime, input, output string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	args := []string{"-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-threads", "1", "-i", input,
		"-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-fflags", "+bitexact"}
	if strings.HasPrefix(mime, "image/") {
		args = append(args, "-frames:v", "1", "-c:v", "libwebp", "-pix_fmt", "bgra", "-quality", "90", "-threads", "1", "-f", "webp")
	} else {
		muxer, ok := muxers[mime]
		if !ok {
			return fmt.Errorf("no copy of %s", mime)
		}
		args = append(args, "-map", "0:V:0?", "-map", "0:a:0?", "-c", "copy", "-f", muxer)
		switch muxer {
		case "mp4", "mov":
			args = append(args, "-movflags", "+faststart")
		case "mp3":
			args = append(args, "-id3v2_version", "0")
		}
	}
	out, err := exec.CommandContext(ctx, "ffmpeg", append(args, output)...).CombinedOutput()
	if err != nil {
		err = fmt.Errorf("ffmpeg: %w: %s", err, strings.TrimSpace(string(out)))
		if !errors.Is(ctx.Err(), context.Canceled) {
			slog.Warn("Copy a shared file without its metadata", "error", err)
		}
	}
	return err
}
