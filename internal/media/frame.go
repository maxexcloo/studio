package media

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func (f *Files) Frame(ctx context.Context, item store.Media, seconds float64) ([]byte, error) {
	source, err := f.original(item)
	if err != nil {
		return nil, err
	}
	var data bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
		"-ss", strconv.FormatFloat(seconds, 'f', 3, 64), "-threads", "1", "-i", source,
		"-map", "0:v:0", "-frames:v", "1", "-an", "-vf", "scale=w='min(2048,iw)':h=-2", "-filter_threads", "1",
		"-threads", "1", "-c:v", "libwebp", "-f", "webp", "pipe:1")
	cmd.Stdout = &data
	err = cmd.Run()
	return data.Bytes(), err
}

var ErrGIF = errors.New("Studio could not make a GIF of this video")

// GIF makes a looping GIF of a video's first 15 seconds at 12 frames per second, at most 480 pixels wide.
// The open file outlives its staging directory, which is gone when GIF returns.
func (f *Files) GIF(ctx context.Context, item store.Media) (*os.File, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	source, err := f.original(item)
	if err != nil {
		return nil, ErrGIF
	}
	dir, err := os.MkdirTemp(f.root, ".staging-gif-")
	if err != nil {
		return nil, ErrGIF
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "video.gif")
	if exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-t", "15", "-i", source, "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf",
		"fps=12,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer",
		"-loop", "0", "-f", "gif", target).Run() != nil {
		return nil, ErrGIF
	}
	file, err := os.Open(target)
	if err != nil {
		return nil, ErrGIF
	}
	return file, nil
}

// SaveFrame adds one frame of a video to the gallery as an image that keeps the video's prompt.
func (f *Files) SaveFrame(ctx context.Context, item store.Media, seconds float64) (store.Media, error) {
	data, err := f.Frame(ctx, item, seconds)
	if err != nil || len(data) == 0 {
		return store.Media{}, ErrFrame
	}
	return f.Ingest(ctx, rand.Text(), Input{Body: io.NopCloser(bytes.NewReader(data)), Record: store.Media{
		AccountID: item.AccountID, Kind: "image", MIME: "image/webp", Action: "frame", Title: item.Title,
		Prompt: item.Prompt, Model: item.Model, Params: item.Params, ParentID: &item.ID,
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
