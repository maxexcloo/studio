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

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// EditRefusal is why a clip can't take an edit; other failures are Studio's own.
type EditRefusal string

func (e EditRefusal) Error() string { return string(e) }

var ErrEditBusy = errors.New("Another video edit is running. Try again when it finishes.")

var editSlot = make(chan struct{}, 1)

// Edits are the edits EditVideo makes.
var Edits = []string{"reverse", "loop", "smooth", "slow"}

func (f *Files) EditVideo(ctx context.Context, item items.Media, edit string) (items.Media, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	select {
	case editSlot <- struct{}{}:
		defer func() { <-editSlot }()
	default:
		return items.Media{}, ErrEditBusy
	}
	source := f.original(item)
	probed, err := probeMedia(ctx, source)
	duration, fps, width, height := probed.duration, probed.fps, probed.width, probed.height
	if err != nil || duration <= 0 || duration > 120 || width <= 0 || height <= 0 || width > 3840 || height > 2160 || fps <= 0 || fps > 120 {
		return items.Media{}, EditRefusal("Video edits require a readable clip of up to two minutes and 3840 × 2160")
	}
	var filter, audio string
	switch edit {
	case "reverse", "loop":
		if float64(width)*float64(height)*duration*fps > 96e6 {
			return items.Media{}, EditRefusal("That clip is too large to reverse. Try a shorter or smaller clip.")
		}
		filter, audio = "reverse", "areverse"
		if edit == "loop" {
			filter = "split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1:a=0"
			audio = ""
			duration = 2*duration - 1/fps
		}
	case "smooth":
		if fps >= 60 {
			return items.Media{}, EditRefusal("This clip already plays at 60 frames per second or more")
		}
		filter, audio = interpolate(min(60, 2*fps), duration), "anull"
	case "slow":
		duration *= 2
		filter, audio = "setpts=2*PTS,"+interpolate(fps, duration), "atempo=0.5"
	default:
		return items.Media{}, EditRefusal("Unknown video edit")
	}
	if edit == "smooth" || edit == "slow" {
		filter += fmt.Sprintf(",crop=%d:%d:0:0", width+width%2, height+height%2)
	}
	dir, err := os.MkdirTemp(f.root, ".staging-edit-")
	if err != nil {
		return items.Media{}, err
	}
	defer os.RemoveAll(dir)
	target := filepath.Join(dir, "edit.mp4")
	args := append([]string{"-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "2", "-i", source,
		"-filter_threads", "2", "-filter_complex_threads", "2", "-vf", filter + ",pad=ceil(iw/2)*2:ceil(ih/2)*2"}, h264...)
	if audio != "" {
		args = append(args, "-map", "0:a:0?", "-af", audio, "-c:a", "aac")
	}
	if err := exec.CommandContext(ctx, "ffmpeg", append(args, target)...).Run(); err != nil {
		return items.Media{}, fmt.Errorf("ffmpeg %s: %w", edit, err)
	}
	body, err := os.Open(target)
	if err != nil {
		return items.Media{}, err
	}
	resultMedia, err := f.Ingest(ctx, rand.Text(), Input{Body: body, Record: items.Media{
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
func (f *Files) FrameRate(ctx context.Context, item items.Media) (float64, error) {
	if rate, err := f.db.Items.FrameRate(ctx, item.Path); err != nil || rate > 0 {
		return rate, err
	}
	probed, err := probeMedia(ctx, f.original(item))
	if err != nil || probed.fps <= 0 {
		return probed.fps, err
	}
	return probed.fps, f.db.Items.SetFrameRate(ctx, item.Path, probed.fps)
}

// probeMedia reads an image or video's length, frame rate, size, encoding and whether it has sound with ffprobe.
func probeMedia(ctx context.Context, path string) (videoInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file",
		"-show_entries", "stream=codec_type,codec_name,codec_tag_string,pix_fmt,width,height,r_frame_rate,duration:stream_side_data=rotation:format=duration,format_name", "-of", "json", path)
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
			FrameRate string                       `json:"r_frame_rate"`
			Duration  string                       `json:"duration"`
			SideData  []struct{ Rotation float64 } `json:"side_data_list"`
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
			for _, side := range stream.SideData {
				// A phone's upright clip is stored on its side, and ffmpeg turns it as it reads it.
				if math.Mod(math.Abs(side.Rotation), 180) == 90 {
					out.width, out.height = stream.Height, stream.Width
				}
			}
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
// last. The extension takes the clip's size and frame rate.
func (f *Files) JoinExtension(ctx context.Context, clip int64, input Input) (Input, error) {
	defer input.Body.Close()
	source, err := f.db.Items.Media(ctx, input.Record.AccountID, clip)
	if err != nil {
		return input, fmt.Errorf("%w: %w", ErrJoin, err)
	}
	dir, err := os.MkdirTemp(f.root, ".staging-join-")
	if err != nil {
		return input, err
	}
	joined, size, err := func() (io.ReadCloser, videoInfo, error) {
		added := filepath.Join(dir, "extension.mp4")
		file, err := os.Create(added)
		if err != nil {
			return nil, videoInfo{}, err
		}
		_, err = io.Copy(file, input.Body)
		// A download that drops is the provider's to fetch again, so it stays apart from a failed join.
		if err = cmp.Or(err, file.Close()); err != nil {
			return nil, videoInfo{}, err
		}
		pieces, err := readPieces(ctx, f.original(source), added)
		if err == nil {
			pieces[1].repeats = true
			joined, size, joinErr := joinPieces(ctx, dir, pieces, pieces[0].fps)
			if joinErr == nil {
				return joined, size, nil
			}
			err = joinErr
		}
		return nil, videoInfo{}, fmt.Errorf("%w: %w", ErrJoin, err)
	}()
	if err != nil {
		os.RemoveAll(dir)
		return input, err
	}
	input.Body, input.Record.MIME = joined, "video/mp4"
	input.Record.Width, input.Record.Height, input.Record.Duration = size.width, size.height, size.duration
	return input, nil
}

// MaxJoin is the most clips one join takes, as many as a tool call may name.
const MaxJoin = 50

// maxJoinPixels is how many pixels a join may encode, about ten minutes of 1080p at 24 frames a second.
const maxJoinPixels = 30e9

// maxJoinSources is how many pixels a join's sources may have between them, as ffmpeg holds a few
// frames of each at once: about a gigabyte for 24 clips of 1080p.
const maxJoinSources = 50e6

// JoinClips plays the account's videos one after another as one new video, in the order given and
// encoded once. Each clip shows its upscale where it has one, and the first sets the size, which a
// clip of another shape fits inside. The fastest clip sets the frame rate, so none loses a frame.
// It waits for a video edit under way.
func (f *Files) JoinClips(ctx context.Context, account int64, ids []int64, from provenance.Origin) (items.Media, error) {
	if len(ids) < 2 || len(ids) > MaxJoin {
		return items.Media{}, EditRefusal(fmt.Sprintf("Choose from two to %d videos to join", MaxJoin))
	}
	paths := make([]string, len(ids))
	clips := make([]provenance.Reference, len(ids))
	for i, id := range ids {
		item, err := f.db.Items.Media(ctx, account, id)
		if err != nil {
			return items.Media{}, err
		}
		if item.Kind != "video" {
			return items.Media{}, EditRefusal("Only videos can be joined")
		}
		if item.UpscaleID != nil {
			if item, err = f.db.Items.Media(ctx, account, *item.UpscaleID); err != nil {
				return items.Media{}, err
			}
		}
		paths[i], clips[i] = f.original(item), provenance.Reference{ID: id, Role: "video"}
	}
	select {
	case editSlot <- struct{}{}:
		defer func() { <-editSlot }()
	case <-ctx.Done():
		return items.Media{}, ctx.Err()
	}
	pieces, err := readPieces(ctx, paths...)
	if errors.Is(err, errNoPicture) {
		return items.Media{}, EditRefusal("Studio could not read one of these videos")
	} else if err != nil {
		return items.Media{}, err
	}
	var duration, fps, sources float64
	for _, piece := range pieces {
		if piece.duration <= 0 || piece.width*piece.height > 3840*2160 || piece.fps > 120 {
			return items.Media{}, EditRefusal("Joining takes readable videos of up to 3840 × 2160 and 120 frames per second")
		}
		duration += piece.duration
		sources += float64(piece.width * piece.height)
		fps = max(fps, piece.fps)
	}
	if sources > maxJoinSources || float64(pieces[0].width)*float64(pieces[0].height)*duration*fps > maxJoinPixels {
		return items.Media{}, EditRefusal("Those videos are too long or large to join. Try fewer or smaller ones.")
	}
	dir, err := os.MkdirTemp(f.root, ".staging-join-")
	if err != nil {
		return items.Media{}, err
	}
	joined, size, err := joinPieces(ctx, dir, pieces, fps)
	if err != nil {
		os.RemoveAll(dir)
		return items.Media{}, err
	}
	return f.Ingest(ctx, rand.Text(), Input{Body: joined, Record: items.Media{
		AccountID: account, Kind: "video", MIME: "video/mp4", Action: "video-edit",
		Origin: from.Kind, OriginRef: from.Ref, OriginDetail: from.Detail,
		Width: size.width, Height: size.height, Duration: size.duration,
		Settings: provenance.Settings{References: clips},
	}})
}

// joinPiece is one of the files a join plays in turn.
type joinPiece struct {
	videoInfo
	path string
	// repeats leaves out its first frame, which the piece before it ends on.
	repeats bool
}

var errNoPicture = errors.New("no picture")

func readPieces(ctx context.Context, paths ...string) ([]joinPiece, error) {
	pieces := make([]joinPiece, len(paths))
	for i, path := range paths {
		info, err := probeMedia(ctx, path)
		if err == nil && (info.width <= 0 || info.height <= 0 || info.fps <= 0) {
			err = errNoPicture
		}
		if err != nil {
			return nil, fmt.Errorf("reading %s: %w", filepath.Base(path), err)
		}
		pieces[i] = joinPiece{videoInfo: info, path: path}
	}
	return pieces, nil
}

// joinPieces writes the pieces as one MP4 in dir, encoded once at the first one's size and at fps,
// and returns it with its size and length. A piece without sound plays silent beside one with it.
func joinPieces(ctx context.Context, dir string, pieces []joinPiece, fps float64) (io.ReadCloser, videoInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	out := videoInfo{width: pieces[0].width + pieces[0].width%2, height: pieces[0].height + pieces[0].height%2, fps: fps}
	for _, p := range pieces {
		out.sound = out.sound || p.sound
	}
	args := []string{"-nostdin", "-v", "error", "-protocol_whitelist", "file"}
	var chains, inputs strings.Builder
	for i, p := range pieces {
		args = append(args, "-threads", "2", "-i", p.path)
		length, picture, sound := p.duration, "", ""
		if p.repeats {
			length -= 1 / p.fps
			picture, sound = "trim=start_frame=1,", fmt.Sprintf("atrim=start=%f,", 1/p.fps)
		}
		// Whole frames, which the sound matches, so every piece starts right after the one before.
		frames := max(math.Round(length*fps), 0)
		length = frames / fps
		out.duration += length
		fmt.Fprintf(&chains, "[%d:v:0]%ssetpts=PTS-STARTPTS,fps=%s,", i, picture, strconv.FormatFloat(fps, 'g', -1, 64))
		if frames > 0 {
			fmt.Fprintf(&chains, "tpad=stop=-1:stop_mode=clone,trim=end_frame=%.0f,", frames)
		}
		// A shape a few pixels off fills the picture rather than leaving slivers beside it.
		if shape := float64(p.width) * float64(out.height) / float64(p.height) / float64(out.width); shape > 0.97 && shape < 1.03 {
			fmt.Fprintf(&chains, "scale=%d:%d", out.width, out.height)
		} else {
			fmt.Fprintf(&chains, "scale=%[1]d:%[2]d:force_original_aspect_ratio=decrease,pad=%[1]d:%[2]d:-1:-1", out.width, out.height)
		}
		fmt.Fprintf(&chains, ",setsar=1,format=yuv420p[v%d];", i)
		fmt.Fprintf(&inputs, "[v%d]", i)
		if !out.sound {
			continue
		}
		if p.sound {
			fmt.Fprintf(&chains, "[%d:a:0]%sasetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=0:%f,asetpts=PTS-STARTPTS[a%d];", i, sound, length, i)
		} else {
			fmt.Fprintf(&chains, "anullsrc=r=48000:cl=stereo,atrim=duration=%f[a%d];", length, i)
		}
		fmt.Fprintf(&inputs, "[a%d]", i)
	}
	args = append(args, "-filter_threads", "2", "-filter_complex_threads", "2")
	if out.sound {
		args = append(args, "-filter_complex", fmt.Sprintf("%s%sconcat=n=%d:v=1:a=1[v][a]", chains.String(), inputs.String(), len(pieces)),
			"-map", "[v]", "-map", "[a]", "-c:a", "aac")
	} else {
		args = append(args, "-filter_complex", fmt.Sprintf("%s%sconcat=n=%d:v=1:a=0[v]", chains.String(), inputs.String(), len(pieces)), "-map", "[v]")
	}
	target := filepath.Join(dir, "joined.mp4")
	// The clip is encoded again each time it is extended, so it keeps more than ffmpeg's default quality.
	args = append(args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", target)
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		lines := strings.Split(strings.TrimSpace(stderr.String()), "\n")
		return nil, videoInfo{}, fmt.Errorf("ffmpeg join: %w: %s", err, lines[len(lines)-1])
	}
	file, err := os.Open(target)
	if err != nil {
		return nil, videoInfo{}, err
	}
	return &tempFile{File: file, dir: dir}, out, nil
}
