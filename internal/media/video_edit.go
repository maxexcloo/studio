package media

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// EditRefusal is why a clip can't take an edit; other failures are Studio's own.
type EditRefusal string

func (e EditRefusal) Error() string { return string(e) }

var ErrEditBusy = errors.New("Another video edit is running. Try again when it finishes.")

var editSlot = make(chan struct{}, 1)

func (f *Files) EditVideo(ctx context.Context, item store.Media, edit string) (store.Media, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	select {
	case editSlot <- struct{}{}:
		defer func() { <-editSlot }()
	default:
		return store.Media{}, ErrEditBusy
	}
	source := f.original(item)
	probed, err := probeMedia(ctx, source)
	duration, fps, width, height := probed.duration, probed.fps, probed.width, probed.height
	if err != nil || duration <= 0 || duration > 120 || width <= 0 || height <= 0 || width > 3840 || height > 2160 || fps <= 0 || fps > 120 {
		return store.Media{}, EditRefusal("Video edits require a readable clip of up to two minutes and 3840 × 2160")
	}
	var filter, audio string
	switch edit {
	case "reverse", "loop":
		if float64(width)*float64(height)*duration*fps > 96e6 {
			return store.Media{}, EditRefusal("That clip is too large to reverse. Try a shorter or smaller clip.")
		}
		filter, audio = "reverse", "areverse"
		if edit == "loop" {
			filter = "split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1:a=0"
			audio = ""
			duration = 2*duration - 1/fps
		}
	case "smooth":
		if fps >= 60 {
			return store.Media{}, EditRefusal("This clip already plays at 60 frames per second or more")
		}
		filter, audio = interpolate(min(60, 2*fps), duration), "anull"
	case "slow":
		duration *= 2
		filter, audio = "setpts=2*PTS,"+interpolate(fps, duration), "atempo=0.5"
	default:
		return store.Media{}, EditRefusal("Unknown video edit")
	}
	if edit == "smooth" || edit == "slow" {
		filter += fmt.Sprintf(",crop=%d:%d:0:0", width+width%2, height+height%2)
	}
	dir, err := os.MkdirTemp(f.root, ".staging-edit-")
	if err != nil {
		return store.Media{}, err
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "edit.mp4")
	args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "2", "-i", source,
		"-filter_threads", "2", "-filter_complex_threads", "2", "-vf", filter + ",pad=ceil(iw/2)*2:ceil(ih/2)*2"}, h264...)
	if audio != "" {
		args = append(args, "-map", "0:a:0?", "-af", audio, "-c:a", "aac")
	}
	if err := exec.CommandContext(ctx, "ffmpeg", append(args, target)...).Run(); err != nil {
		return store.Media{}, fmt.Errorf("ffmpeg %s: %w", edit, err)
	}
	body, err := os.Open(target)
	if err != nil {
		return store.Media{}, err
	}
	resultMedia, err := f.Ingest(ctx, rand.Text(), Input{Body: body, Record: store.Media{
		AccountID: item.AccountID, Kind: "video", MIME: "video/mp4", Action: "video-edit",
		Width: width + width%2, Height: height + height%2, Duration: duration,
		Title: item.Title, Prompt: item.Prompt, Settings: item.Settings, SourceMetadata: item.SourceMetadata, Model: item.Model,
		ParentID: &item.ID,
	}})
	return resultMedia, err
}

// h264 encodes a file's first video stream as an MP4 every browser plays from its first bytes.
var h264 = []string{"-map", "0:v:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast", "-movflags", "+faststart"}

func interpolate(fps, duration float64) string {
	return fmt.Sprintf("pad=max(32\\,ceil(iw/2)*2):max(32\\,ceil(ih/2)*2),tpad=stop_mode=clone:stop=3,minterpolate=fps=%.0f:mi_mode=mci,trim=duration=%.6f", math.Round(fps), duration)
}

type videoInfo struct {
	duration, fps float64
	width, height int
	sound         bool
	// container, codec, tag and pixels are ffprobe's names for the file's format and its video
	// stream's codec, codec tag and pixel format.
	container, codec, tag, pixels string
}

// FrameRate is a video's frames a second, as ffprobe reads its file the first time, kept after.
func (f *Files) FrameRate(ctx context.Context, item store.Media) (float64, error) {
	if rate, err := f.db.FrameRate(ctx, item.Path); err != nil || rate > 0 {
		return rate, err
	}
	probed, err := probeMedia(ctx, f.original(item))
	if err != nil || probed.fps <= 0 {
		return probed.fps, err
	}
	return probed.fps, f.db.SetFrameRate(ctx, item.Path, probed.fps)
}

// probeMedia reads an image or video's length, frame rate, size, encoding and whether it has sound with ffprobe.
func probeMedia(ctx context.Context, path string) (videoInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file",
		"-show_entries", "stream=codec_type,codec_name,codec_tag_string,pix_fmt,width,height,r_frame_rate:format=duration,format_name", "-of", "json", path)
	result, err := cmd.Output()
	if err != nil {
		return videoInfo{}, err
	}
	var info struct {
		Format struct {
			Duration string
			Name     string `json:"format_name"`
		}
		Streams []struct {
			Kind      string `json:"codec_type"`
			Codec     string `json:"codec_name"`
			Tag       string `json:"codec_tag_string"`
			Pixels    string `json:"pix_fmt"`
			Width     int
			Height    int
			FrameRate string `json:"r_frame_rate"`
		}
	}
	if err := json.Unmarshal(result, &info); err != nil {
		return videoInfo{}, err
	}
	out := videoInfo{container: info.Format.Name}
	out.duration, _ = strconv.ParseFloat(info.Format.Duration, 64)
	for _, stream := range info.Streams {
		out.sound = out.sound || stream.Kind == "audio"
	}
	for _, stream := range info.Streams {
		if stream.Kind == "video" {
			out.width, out.height = stream.Width, stream.Height
			out.codec, out.tag, out.pixels = stream.Codec, stream.Tag, stream.Pixels
			a, b, _ := strings.Cut(stream.FrameRate, "/")
			n, _ := strconv.ParseFloat(a, 64)
			d, _ := strconv.ParseFloat(b, 64)
			if d > 0 {
				out.fps = n / d
			}
			break
		}
	}
	return out, nil
}

// JoinAudio puts a video's picture and its separate sound, both MP4, in one MP4 without re-encoding
// either. Closing what it returns removes it.
func (f *Files) JoinAudio(ctx context.Context, picture, sound io.Reader) (io.ReadCloser, error) {
	dir, err := os.MkdirTemp(f.root, ".staging-join-")
	if err != nil {
		return nil, err
	}
	file, err := joinAudio(ctx, dir, picture, sound)
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	return file, nil
}

func joinAudio(ctx context.Context, dir string, picture, sound io.Reader) (io.ReadCloser, error) {
	paths := []string{filepath.Join(dir, "picture.mp4"), filepath.Join(dir, "sound.mp4")}
	for i, from := range []io.Reader{picture, sound} {
		file, err := os.Create(paths[i])
		if err != nil {
			return nil, err
		}
		_, err = io.Copy(file, from)
		if err = cmp.Or(err, file.Close()); err != nil {
			return nil, err
		}
	}
	target := filepath.Join(dir, "joined.mp4")
	if err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", paths[0], "-i", paths[1],
		"-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", target).Run(); err != nil {
		return nil, fmt.Errorf("ffmpeg join: %w", err)
	}
	file, err := os.Open(target)
	if err != nil {
		return nil, err
	}
	return joined{file, dir}, nil
}

// joined is a file whose staging directory goes when it closes.
type joined struct {
	*os.File
	dir string
}

func (s joined) Close() error {
	err := s.File.Close()
	os.RemoveAll(s.dir)
	return err
}
