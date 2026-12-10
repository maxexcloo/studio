package media

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// Frame reads the frame a video shows `seconds` in as WebP. Negative seconds, or a time past the
// last frame's start (the clip's last moments), read its last frame.
func (f *Files) Frame(ctx context.Context, item store.Media, seconds float64) ([]byte, error) {
	source, err := f.original(item)
	if err != nil {
		return nil, err
	}
	frame := func(seek []string, output ...string) *exec.Cmd {
		args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file"}, seek...)
		args = append(args, "-threads", "1", "-i", source, "-map", "0:v:0", "-an",
			"-vf", "scale=w='min(2048,iw)':h=-2", "-filter_threads", "1", "-threads", "1", "-c:v", "libwebp")
		return exec.CommandContext(ctx, "ffmpeg", append(args, output...)...)
	}
	if seconds >= 0 {
		var data bytes.Buffer
		cmd := frame([]string{"-ss", strconv.FormatFloat(seconds, 'f', 3, 64)}, "-frames:v", "1", "-f", "webp", "pipe:1")
		cmd.Stdout = &data
		if err := cmd.Run(); err != nil || data.Len() > 0 {
			return data.Bytes(), err
		}
	}
	// The last frame is what remains of the clip's final half second once each frame overwrites it.
	dir, err := os.MkdirTemp(f.root, ".staging-frame-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "frame.webp")
	if err := frame([]string{"-sseof", "-0.5"}, "-update", "1", "-f", "image2", target).Run(); err != nil {
		return nil, err
	}
	return os.ReadFile(target)
}

// GIF makes a looping GIF of a video's first 15 seconds at 12 frames per second, at most 480 pixels wide.
// The open file outlives its staging directory, which is gone when GIF returns.
func (f *Files) GIF(ctx context.Context, item store.Media) (*os.File, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	source, err := f.original(item)
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(f.root, ".staging-gif-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "video.gif")
	if err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-t", "15", "-i", source, "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf",
		"fps=12,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer",
		"-loop", "0", "-f", "gif", target).Run(); err != nil {
		return nil, fmt.Errorf("ffmpeg gif: %w", err)
	}
	return os.Open(target)
}

// SaveFrame adds one frame of a video to the gallery as an image that keeps the video's prompt.
func (f *Files) SaveFrame(ctx context.Context, item store.Media, seconds float64) (store.Media, error) {
	data, err := f.Frame(ctx, item, seconds)
	if err != nil || len(data) == 0 {
		return store.Media{}, ErrFrame
	}
	return f.Ingest(ctx, rand.Text(), Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: item.AccountID, Kind: "image", MIME: "image/webp", Action: "frame", Title: item.Title,
		Prompt: item.Prompt, Model: item.Model, Settings: item.Settings, SourceMetadata: item.SourceMetadata, ParentID: &item.ID,
	}})
}

var ErrFrame = errors.New("Studio could not read this video frame")

var ErrFramePosition = errors.New("Invalid video frame position")
var ErrNoVideo = errors.New("Frame is outside an available video")

// CheckFrame checks that a frame position lies within an available video.
func CheckFrame(item store.Media, seconds float64) error {
	if seconds < 0 || seconds > 21600 || math.IsNaN(seconds) {
		return ErrFramePosition
	}
	if item.Kind != "video" || item.DeletedAt != nil || item.Duration > 0 && seconds >= item.Duration {
		return ErrNoVideo
	}
	return nil
}

// PNG reads an image as PNG, converting any other format.
func (f *Files) PNG(ctx context.Context, item store.Media) ([]byte, error) {
	if item.MIME == "image/png" {
		file, err := f.Open(item, false)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		return io.ReadAll(file)
	}
	source, err := f.original(item)
	if err != nil {
		return nil, err
	}
	var data bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
		"-threads", "1", "-i", source, "-map", "0:v:0", "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1")
	cmd.Stdout = &data
	return data.Bytes(), cmd.Run()
}
