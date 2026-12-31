package media

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Frame reads the frame a video shows `seconds` in as WebP. Negative seconds, or a time past the
// last frame's start (the clip's last moments), read its last frame.
func (f *Files) Frame(ctx context.Context, item items.Media, seconds float64) ([]byte, error) {
	return f.frame(ctx, item, seconds, false)
}

func (f *Files) frame(ctx context.Context, item items.Media, seconds float64, lossless bool) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	source := f.original(item)
	cmdFor := func(seek []string, output ...string) *exec.Cmd {
		args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file"}, seek...)
		args = append(args, "-threads", "1", "-i", source, "-map", "0:v:0", "-an")
		if lossless {
			args = append(args, "-threads", "1", "-c:v", "libwebp", "-lossless", "1")
		} else {
			args = append(args, "-vf", "scale=w='min(2048,iw)':h=-2", "-filter_threads", "1", "-threads", "1", "-c:v", "libwebp")
		}
		// WebP says nothing of which colours a video's values stand for and is read as BT.601, so a BT.709
		// clip's frame came out off, and what continued it jumped: it goes as RGB instead.
		args = append(args, "-pix_fmt", "bgra")
		return exec.CommandContext(ctx, "ffmpeg", append(args, output...)...)
	}
	if seconds >= 0 {
		var data bytes.Buffer
		cmd := cmdFor([]string{"-ss", strconv.FormatFloat(seconds, 'f', 3, 64)}, "-frames:v", "1", "-f", "webp", "pipe:1")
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
	if err := cmdFor([]string{"-sseof", "-0.5"}, "-update", "1", "-f", "image2", target).Run(); err != nil {
		return nil, err
	}
	return os.ReadFile(target)
}

type tempFile struct {
	*os.File
	dir string
}

func (f *tempFile) Close() error {
	err := f.File.Close()
	if rm := os.RemoveAll(f.dir); err == nil {
		err = rm
	}
	return err
}

// GIF makes a looping GIF of a video's first 15 seconds at 12 frames per second, at most 480 pixels wide.
// Closing the returned file removes its staging directory.
func (f *Files) GIF(ctx context.Context, item items.Media) (io.ReadSeekCloser, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	source := f.original(item)
	dir, err := os.MkdirTemp(f.root, ".staging-gif-")
	if err != nil {
		return nil, err
	}
	target := filepath.Join(dir, "video.gif")
	if err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-t", "15", "-i", source, "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf",
		"fps=12,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer",
		"-loop", "0", "-f", "gif", target).Run(); err != nil {
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("ffmpeg gif: %w", err)
	}
	file, err := os.Open(target)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	return &tempFile{File: file, dir: dir}, nil
}

// SaveFrame adds one frame of a video to the gallery as an image that keeps the video's prompt.
func (f *Files) SaveFrame(ctx context.Context, item items.Media, seconds float64) (items.Media, error) {
	return f.saveFrame(ctx, item, seconds, false, false)
}

func (f *Files) saveFrame(ctx context.Context, item items.Media, seconds float64, hidden, lossless bool) (items.Media, error) {
	data, err := f.frame(ctx, item, seconds, lossless)
	if err != nil || len(data) == 0 {
		return items.Media{}, ErrFrame
	}
	return f.Ingest(ctx, rand.Text(), Input{Body: io.NopCloser(bytes.NewReader(data)), Record: items.Media{
		AccountID: item.AccountID, Kind: "image", MIME: "image/webp", Action: "frame",
		Prompt: item.Prompt, Model: item.Model, Settings: item.Settings, SourceMetadata: item.SourceMetadata, ParentID: &item.ID,
		Hidden: hidden,
	}})
}

// StartClip finds the clip a video job starts from: the index of a start reference that is one of
// the account's videos, and the video, or -1 when the job starts from a picture or nothing.
func (f *Files) StartClip(ctx context.Context, account int64, job jobs.Job) (int, items.Media, error) {
	if job.Kind != "video" {
		return -1, items.Media{}, nil
	}
	for i, ref := range job.References {
		if ref.Role != "" && ref.Role != "start" {
			continue
		}
		clip, err := f.db.Items.Media(ctx, account, ref.ID)
		if errors.Is(err, sql.ErrNoRows) || err == nil && clip.Kind != "video" {
			// The queue rejects a missing reference; a picture starts the video as it is.
			return -1, items.Media{}, nil
		}
		return i, clip, err
	}
	return -1, items.Media{}, nil
}

// Extend continues a clip: a video job that starts from a clip starts instead from its last frame,
// kept out of the gallery as the extension's lineage, and becomes the clip's extension, which the
// queue joins onto the clip when it arrives.
func (f *Files) Extend(ctx context.Context, account int64, job *jobs.Job) error {
	i, clip, err := f.StartClip(ctx, account, *job)
	if err != nil || i < 0 {
		return err
	}
	frame, err := f.saveFrame(ctx, clip, -0.1, true, true)
	if err != nil {
		return err
	}
	job.References[i].ID, job.ParentID, job.Action = frame.ID, &clip.ID, "extend"
	return nil
}

var ErrFrame = errors.New("Studio could not read this video frame")

// MaxClip is the largest video or audio file Studio sends as a reference clip or sound.
const MaxClip = 64 << 20

// Clip reads a video's or audio file as it is, and whether it has sound.
func (f *Files) Clip(ctx context.Context, item items.Media) ([]byte, bool, error) {
	path := f.original(item)
	if info, err := os.Stat(path); err != nil {
		return nil, false, err
	} else if info.Size() > MaxClip {
		return nil, false, fmt.Errorf("reference clips can be up to %d MB", MaxClip>>20)
	}
	probed, err := probeMedia(ctx, path)
	if err != nil {
		return nil, false, err
	}
	data, err := os.ReadFile(path)
	return data, probed.sound, err
}

var ErrFramePosition = errors.New("Invalid video frame position")
var ErrNoVideo = errors.New("Frame is outside an available video")

// CheckFrame checks that a frame position lies within an available video.
func CheckFrame(item items.Media, seconds float64) error {
	if seconds < 0 || seconds > 21600 || math.IsNaN(seconds) {
		return ErrFramePosition
	}
	if item.Kind != "video" || item.Duration > 0 && seconds >= item.Duration {
		return ErrNoVideo
	}
	return nil
}

// PNG reads an image upright as PNG, shrunk to at most maxPixels when that is set. A PNG that
// needs no shrinking is read as it is.
func (f *Files) PNG(ctx context.Context, item items.Media, maxPixels int) ([]byte, error) {
	scale := 1.0
	if pixels := item.Width * item.Height; maxPixels > 0 && pixels > maxPixels {
		scale = math.Sqrt(float64(maxPixels) / float64(pixels))
	}
	if item.MIME == "image/png" && scale == 1 {
		file, err := f.Open(item, false)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		return io.ReadAll(file)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	source := f.original(item)
	var data bytes.Buffer
	// ffmpeg turns a photo upright from its EXIF orientation before the scale.
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
		"-threads", "1", "-i", source, "-map", "0:v:0", "-frames:v", "1",
		"-vf", fmt.Sprintf("scale=max(1\\,trunc(iw*%[1]f)):max(1\\,trunc(ih*%[1]f))", scale),
		"-c:v", "png", "-f", "image2pipe", "pipe:1")
	cmd.Stdout = &data
	err := cmd.Run()
	return data.Bytes(), err
}
