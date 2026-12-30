package capability

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// MaxReferences is how many reference images an image job takes when its model's card doesn't say.
const MaxReferences = 4

// VideoInputs is what a video model's card says it reads: keyframes (first_frame and last_frame
// file parts), reference media under ref2va (pictures as ref_image_N, clips as ref_video_N and
// sounds as ref_audio_N), a song or a video's sound as its soundtrack (guide_audio) and, unless the card says
// otherwise, a start picture (input_reference).
type VideoInputs struct {
	images, videos, audios int
	Keyframes              bool
	keyframesWithRefs      bool
	noPicture              bool
	song                   bool
}

func VideoInputsOf(m radiance.Model) VideoInputs {
	c := m.Capabilities
	keyframes := c.VideoKeyframes != nil && *c.VideoKeyframes
	return VideoInputs{images: c.VideoMaxRefs, videos: c.VideoMaxRefVideos, audios: c.VideoMaxRefAudios,
		Keyframes: keyframes, keyframesWithRefs: keyframes && c.VideoKeyframesWithRefs, noPicture: c.VideoImageCond != nil && !*c.VideoImageCond, song: c.VideoGuideAudio}
}

// ClipRole says whether a video reference role takes a video rather than a picture: a clip
// ("video") or its sound alone ("audio").
func ClipRole(role string) bool { return role == "video" || role == "audio" }

// ReferenceFields names the Radiance field each reference fills, from its role and the model's
// card. An image job's references are edit pictures (images). A video's start is a first_frame
// for a keyframe model and otherwise input_reference; its end is a last_frame; its references are
// ref_image_N, its videos ref_video_N and its audios ref_audio_N. Keyframes and reference media
// don't mix; a song (guide_audio) goes with either.
func ReferenceFields(kind string, roles []string, video VideoInputs) ([]string, error) {
	fields := make([]string, len(roles))
	count := map[string]int{}
	for i, role := range roles {
		count[role]++
		switch {
		case kind == "image" && role == "reference":
			fields[i] = "images"
		case kind == "video" && role == "start" && count[role] == 1 && video.Keyframes:
			fields[i] = "first_frame"
		case kind == "video" && role == "start" && video.noPicture:
			return nil, fmt.Errorf("%w: this model makes video from text only, not from a picture", failures.ErrInvalidJob)
		case kind == "video" && role == "start" && count[role] == 1:
			fields[i] = "input_reference"
		case kind == "video" && role == "end" && count[role] == 1 && video.Keyframes:
			fields[i] = "last_frame"
		case kind == "video" && role == "reference" && count[role] <= video.images:
			fields[i] = "ref_image_" + strconv.Itoa(count[role])
		case kind == "video" && role == "video" && count[role] <= video.videos:
			fields[i] = "ref_video_" + strconv.Itoa(count[role])
		case kind == "video" && role == "audio" && count[role] <= video.audios:
			fields[i] = "ref_audio_" + strconv.Itoa(count[role])
		case kind == "video" && role == "song" && count[role] == 1 && video.song:
			fields[i] = "guide_audio"
		case kind == "image":
			return nil, fmt.Errorf("%w: Radiance takes image references only in the \"reference\" role", failures.ErrInvalidJob)
		default:
			return nil, fmt.Errorf("%w: this model takes %s", failures.ErrInvalidJob, video.describe())
		}
	}
	if !video.keyframesWithRefs && count["reference"]+count["video"]+count["audio"] > 0 && count["start"]+count["end"] > 0 {
		return nil, fmt.Errorf("%w: Radiance takes a video's \"start\" and \"end\" references or its \"reference\", \"video\" and \"audio\" ones, not both", failures.ErrInvalidJob)
	}
	return fields, nil
}

// AudioFields names the field an audio job's references fill, all the one list, refusing more than
// the model clones a voice from.
func AudioFields(references []provenance.Reference, most int) ([]string, error) {
	switch {
	case most <= 0:
		return nil, fmt.Errorf("%w: this model takes no audio references", failures.ErrInvalidJob)
	case len(references) > most:
		return nil, fmt.Errorf("%w: this model takes up to %d audio references", failures.ErrInvalidJob, most)
	case slices.ContainsFunc(references, func(ref provenance.Reference) bool { return ref.Role != "reference" }):
		return nil, fmt.Errorf("%w: Radiance takes audio references only in the \"reference\" role", failures.ErrInvalidJob)
	}
	return slices.Repeat([]string{"references"}, len(references)), nil
}

// describe names the video references a model takes, for a refusal.
func (v VideoInputs) describe() string {
	var takes []string
	switch {
	case v.Keyframes:
		takes = append(takes, "one \"start\" and one \"end\" video reference")
	case !v.noPicture:
		takes = append(takes, "one video reference, in the \"start\" role")
	}
	if v.images > 0 {
		takes = append(takes, "up to "+strconv.Itoa(v.images)+" in the \"reference\" role")
	}
	if v.videos > 0 {
		takes = append(takes, "up to "+strconv.Itoa(v.videos)+" in the \"video\" role")
	}
	if v.audios > 0 {
		takes = append(takes, "up to "+strconv.Itoa(v.audios)+" in the \"audio\" role")
	}
	if v.song {
		takes = append(takes, "one in the \"song\" role")
	}
	if len(takes) == 0 {
		return "no video references"
	}
	return strings.Join(takes, ", or ")
}
