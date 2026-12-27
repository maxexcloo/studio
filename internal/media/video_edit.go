package media

import (
	"bytes"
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
		Prompt: item.Prompt, Settings: item.Settings, SourceMetadata: item.SourceMetadata, Model: item.Model,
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
		"-show_entries", "stream=codec_type,codec_name,codec_tag_string,pix_fmt,width,height,r_frame_rate,duration:format=duration,format_name", "-of", "json", path)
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
			Duration  string `json:"duration"`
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
			if vdur, err := strconv.ParseFloat(stream.Duration, 64); err == nil && vdur > 0 {
				out.duration = vdur
			}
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
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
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
	return &tempFile{File: file, dir: dir}, nil
}

// ErrJoin is an extension Studio could not join onto the clip it continues.
var ErrJoin = errors.New("Studio could not join this extension onto its video")

// JoinExtension puts an extension after the account's clip it continues, as one MP4 that input
// then describes: the clip, then the extension without its first frame, which repeats the clip's
// last. The extension takes the clip's size and frame rate, and a piece without sound plays silent
// beside one with it.
func (f *Files) JoinExtension(ctx context.Context, clip int64, input Input) (Input, error) {
	defer input.Body.Close()
	source, err := f.db.Media(ctx, input.Record.AccountID, clip)
	if err != nil {
		return input, fmt.Errorf("%w: %w", ErrJoin, err)
	}
	dir, err := os.MkdirTemp(f.root, ".staging-join-")
	if err != nil {
		return input, err
	}
	file, size, err := joinExtension(ctx, dir, f.original(source), input.Body)
	if err != nil {
		os.RemoveAll(dir)
		return input, err
	}
	input.Body, input.Record.MIME = file, "video/mp4"
	input.Record.Width, input.Record.Height, input.Record.Duration = size.width, size.height, size.duration
	return input, nil
}

// joinExtension writes the joined clip in dir and returns it with its size and length.
func joinExtension(ctx context.Context, dir, source string, extension io.Reader) (io.ReadCloser, videoInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	added := filepath.Join(dir, "extension.mp4")
	file, err := os.Create(added)
	if err != nil {
		return nil, videoInfo{}, err
	}
	_, err = io.Copy(file, extension)
	// A download that drops is the provider's to fetch again, so it stays apart from a failed join.
	if err = cmp.Or(err, file.Close()); err != nil {
		return nil, videoInfo{}, err
	}
	var first, second videoInfo
	for _, piece := range []struct {
		info *videoInfo
		path string
	}{{&first, source}, {&second, added}} {
		*piece.info, err = probeMedia(ctx, piece.path)
		if err == nil && (piece.info.width <= 0 || piece.info.height <= 0 || piece.info.fps <= 0) {
			err = errors.New("no picture")
		}
		if err != nil {
			return nil, videoInfo{}, fmt.Errorf("%w: reading %s: %w", ErrJoin, filepath.Base(piece.path), err)
		}
	}
	filter := fmt.Sprintf("[0:v:0]setpts=PTS-STARTPTS,setsar=1[v0];[1:v:0]trim=start_frame=1,setpts=PTS-STARTPTS,fps=%f,scale=%d:%d,setsar=1[v1];",
		first.fps, first.width, first.height)
	args := []string{"-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "2", "-i", source, "-i", added,
		"-filter_threads", "2", "-filter_complex_threads", "2"}
	const even = "pad=ceil(iw/2)*2:ceil(ih/2)*2[v]"
	firstDuration := max(first.duration, 0)
	secondDuration := max(second.duration-1/second.fps, 0)
	if first.sound || second.sound {
		const sound, silence = "aformat=sample_rates=48000:channel_layouts=stereo", "anullsrc=r=48000:cl=stereo,atrim=duration=%f"
		tracks := []string{fmt.Sprintf(silence, firstDuration), fmt.Sprintf(silence, secondDuration)}
		if first.sound {
			tracks[0] = fmt.Sprintf("[0:a:0]asetpts=PTS-STARTPTS,%s,apad,atrim=0:%f,asetpts=PTS-STARTPTS", sound, firstDuration)
		}
		if second.sound {
			tracks[1] = fmt.Sprintf("[1:a:0]atrim=start=%f,asetpts=PTS-STARTPTS,%s,apad,atrim=0:%f,asetpts=PTS-STARTPTS", 1/second.fps, sound, secondDuration)
		}
		filter += tracks[0] + "[a0];" + tracks[1] + "[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[joined][a];[joined]" + even
		args = append(args, "-filter_complex", filter, "-map", "[v]", "-map", "[a]", "-c:a", "aac")
	} else {
		args = append(args, "-filter_complex", filter+"[v0][v1]concat=n=2:v=1:a=0,"+even, "-map", "[v]")
	}
	target := filepath.Join(dir, "joined.mp4")
	// The clip is encoded again each time it is extended, so it keeps more than ffmpeg's default quality.
	args = append(args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", target)
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		lines := strings.Split(strings.TrimSpace(stderr.String()), "\n")
		return nil, videoInfo{}, fmt.Errorf("%w: ffmpeg: %w: %s", ErrJoin, err, lines[len(lines)-1])
	}
	joinedFile, err := os.Open(target)
	if err != nil {
		return nil, videoInfo{}, err
	}
	return &tempFile{File: joinedFile, dir: dir}, videoInfo{width: first.width + first.width%2, height: first.height + first.height%2,
		duration: firstDuration + secondDuration}, nil
}
