package queue

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrReference = errors.New("Choose available references owned by this account")

// ErrSourceGone is the ErrReference of an item that can't run again, as what it was made from is
// deleted.
var ErrSourceGone error = sourceGone{}

type sourceGone struct{}

func (sourceGone) Error() string {
	return "What this was made from has been deleted, so it can't run again"
}
func (sourceGone) Is(target error) bool { return target == ErrReference }

// MaxReferences is how many reference images an image job takes when its model's card doesn't say.
const MaxReferences = 4

// defaultRoles is the role a reference plays when the job names none: an image job's are edit
// pictures, a video's is its first frame and an audio job's are clips whose voice it clones.
var defaultRoles = map[string]string{"audio": "reference", "image": "reference", "video": "start"}

// roleReferences checks the job's references name media and gives each without a role the
// kind's default.
func roleReferences(job *store.Job) error {
	fallback, known := defaultRoles[job.Kind]
	for i, ref := range job.References {
		if !known || ref.ID <= 0 {
			return ErrReference
		}
		job.References[i].Role = cmp.Or(ref.Role, fallback)
	}
	return nil
}

// videoInputs is what a video model's card says it reads: keyframes (first_frame and last_frame
// file parts), reference media under ref2va (pictures as ref_image_N, clips as ref_video_N and
// sounds as ref_audio_N), a song or a video's sound as its soundtrack (guide_audio) and, unless the card says
// otherwise, a start picture (input_reference).
type videoInputs struct {
	images, videos, audios int
	keyframes              bool
	keyframesWithRefs      bool
	noPicture              bool
	song                   bool
}

func videoInputsOf(m radiance.Model) videoInputs {
	c := m.Capabilities
	keyframes := c.VideoKeyframes != nil && *c.VideoKeyframes
	return videoInputs{images: c.VideoMaxRefs, videos: c.VideoMaxRefVideos, audios: c.VideoMaxRefAudios,
		keyframes: keyframes, keyframesWithRefs: keyframes && c.VideoKeyframesWithRefs, noPicture: c.VideoImageCond != nil && !*c.VideoImageCond, song: c.VideoGuideAudio}
}

// clipRole says whether a video reference role takes a video rather than a picture: a clip
// ("video") or its sound alone ("audio").
func clipRole(role string) bool { return role == "video" || role == "audio" }

// referenceFields names the Radiance field each reference fills, from its role and the model's
// card. An image job's references are edit pictures (images). A video's start is a first_frame
// for a keyframe model and otherwise input_reference; its end is a last_frame; its references are
// ref_image_N, its videos ref_video_N and its audios ref_audio_N. Keyframes and reference media
// don't mix; a song (guide_audio) goes with either.
func referenceFields(kind string, roles []string, video videoInputs) ([]string, error) {
	fields := make([]string, len(roles))
	count := map[string]int{}
	for i, role := range roles {
		count[role]++
		switch {
		case kind == "image" && role == "reference":
			fields[i] = "images"
		case kind == "video" && role == "start" && count[role] == 1 && video.keyframes:
			fields[i] = "first_frame"
		case kind == "video" && role == "start" && video.noPicture:
			return nil, fmt.Errorf("%w: this model makes video from text only, not from a picture", ErrInvalidJob)
		case kind == "video" && role == "start" && count[role] == 1:
			fields[i] = "input_reference"
		case kind == "video" && role == "end" && count[role] == 1 && video.keyframes:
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
			return nil, fmt.Errorf("%w: Radiance takes image references only in the \"reference\" role", ErrInvalidJob)
		default:
			return nil, fmt.Errorf("%w: this model takes %s", ErrInvalidJob, video.describe())
		}
	}
	if !video.keyframesWithRefs && count["reference"]+count["video"]+count["audio"] > 0 && count["start"]+count["end"] > 0 {
		return nil, fmt.Errorf("%w: Radiance takes a video's \"start\" and \"end\" references or its \"reference\", \"video\" and \"audio\" ones, not both", ErrInvalidJob)
	}
	return fields, nil
}

// audioFields names the field an audio job's references fill, all the one list, refusing more than
// the model clones a voice from.
func audioFields(references []store.Reference, most int) ([]string, error) {
	switch {
	case most <= 0:
		return nil, fmt.Errorf("%w: this model takes no audio references", ErrInvalidJob)
	case len(references) > most:
		return nil, fmt.Errorf("%w: this model takes up to %d audio references", ErrInvalidJob, most)
	case slices.ContainsFunc(references, func(ref store.Reference) bool { return ref.Role != "reference" }):
		return nil, fmt.Errorf("%w: Radiance takes audio references only in the \"reference\" role", ErrInvalidJob)
	}
	return slices.Repeat([]string{"references"}, len(references)), nil
}

// describe names the video references a model takes, for a refusal.
func (v videoInputs) describe() string {
	var takes []string
	switch {
	case v.keyframes:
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

type cardCacheKey struct{}

type cachedCard struct {
	model string
	card  radiance.Model
	seen  bool
}

// withKnownCard caches one model's capabilities on ctx so prepare/withReferences read it once.
func (q *Queue) withKnownCard(ctx context.Context, model string) (context.Context, error) {
	if cached, ok := ctx.Value(cardCacheKey{}).(cachedCard); ok && cached.model == model {
		return ctx, nil
	}
	card, seen, err := q.knownCard(ctx, model)
	if err != nil {
		return ctx, err
	}
	return context.WithValue(ctx, cardCacheKey{}, cachedCard{model: model, card: card, seen: seen}), nil
}

// knownCard reads the model's last card Radiance listed, and whether Studio has seen one.
func (q *Queue) knownCard(ctx context.Context, model string) (radiance.Model, bool, error) {
	if cached, ok := ctx.Value(cardCacheKey{}).(cachedCard); ok && cached.model == model {
		return cached.card, cached.seen, nil
	}
	var card radiance.Model
	raw, minPixels, seen, err := q.db.ModelCapability(ctx, model)
	if err != nil || !seen {
		return card, false, err
	}
	card.Metadata.MinPixels = minPixels
	return card, true, json.Unmarshal(raw, &card.Capabilities)
}

// referenceFieldsFor checks a job's references against its model's card and names the field each
// fills. A video model whose card Studio has not seen takes a start picture only.
func (q *Queue) referenceFieldsFor(ctx context.Context, job store.Job) ([]string, error) {
	if len(job.References) == 0 {
		return nil, nil
	}
	if job.Kind != "audio" && job.Kind != "image" && job.Kind != "video" {
		return nil, ErrReference
	}
	card, known, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return nil, err
	}
	if job.Kind == "audio" {
		return audioFields(job.References, card.Capabilities.AudioMaxReferences)
	}
	// Radiance refuses each edit on a model that edits no pictures, so none is queued.
	if job.Kind == "image" && job.Provider != store.ProviderCloud && known && !card.Capabilities.ImageEdit {
		return nil, fmt.Errorf("%w: this model edits no pictures; choose a model that edits", ErrInvalidJob)
	}
	if limit := cmp.Or(int(card.Capabilities.ImageMaxRefs), MaxReferences); job.Kind == "image" && len(job.References) > limit {
		return nil, fmt.Errorf("%w: this model takes up to %d references", ErrInvalidJob, limit)
	}
	roles := make([]string, len(job.References))
	for i, ref := range job.References {
		roles[i] = ref.Role
	}
	inputs := videoInputsOf(card)
	// A cloud video starts and ends on pictures; the Cloud plugin sends each model those it takes.
	inputs.keyframes = inputs.keyframes || job.Provider == store.ProviderCloud
	return referenceFields(job.Kind, roles, inputs)
}

func (q *Queue) validateReferences(ctx context.Context, account int64, job store.Job) error {
	if _, err := q.referenceFieldsFor(ctx, job); err != nil {
		return err
	}
	for _, ref := range job.References {
		if _, ok := q.reference(ctx, account, job.Kind, ref); !ok {
			return q.lost(ctx, account, job, ref)
		}
	}
	return nil
}

// lost is why a job can't have a reference: a run of an earlier item took it from that item, so a
// deleted one is that item's source.
func (q *Queue) lost(ctx context.Context, account int64, job store.Job, ref store.Reference) error {
	if job.ParentID != nil && *job.ParentID != ref.ID {
		if _, err := q.db.Media(ctx, account, ref.ID); errors.Is(err, sql.ErrNoRows) {
			return ErrSourceGone
		}
	}
	return ErrReference
}

// SourceKept returns ErrSourceGone once any picture or clip an item was made from is deleted, as a
// run of it needs them all.
func (q *Queue) SourceKept(ctx context.Context, account int64, item store.Media) error {
	for _, ref := range item.Settings.References {
		if _, err := q.db.Media(ctx, account, ref.ID); errors.Is(err, sql.ErrNoRows) {
			return ErrSourceGone
		} else if err != nil {
			return err
		}
	}
	return nil
}

// reference reads a reference's media when it is the account's and of the kind its role takes: a
// video for a clip or sound, audio or a video's soundtrack for a song, audio for an audio job, else a
// picture.
func (q *Queue) reference(ctx context.Context, account int64, kind string, ref store.Reference) (store.Media, bool) {
	item, err := q.db.Media(ctx, account, ref.ID)
	want := "image"
	switch {
	case kind == "audio" || ref.Role == "song" && item.Kind == "audio":
		want = "audio"
	case ref.Role == "song" || clipRole(ref.Role):
		want = "video"
	}
	return item, err == nil && item.Kind == want
}

func (q *Queue) withReferences(ctx context.Context, job store.Job) (store.Job, error) {
	if len(job.References) == 0 {
		return job, nil
	}
	var err error
	if ctx, err = q.withKnownCard(ctx, job.Model); err != nil {
		return job, err
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	fields, err := q.referenceFieldsFor(ctx, job)
	if err != nil {
		return job, err
	}
	if job.Kind == "audio" {
		if err := q.withSpoken(ctx, job, params); err != nil {
			return job, err
		}
		job.Request, err = json.Marshal(params)
		return job, err
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return job, err
	}
	images := []map[string]string{}
	var first image.Config
	// A model that crops a masked edit makes only the box around the mask and puts it back into the
	// picture at its own size, so the picture goes whole and the size is the picture's.
	_, masked := params["mask"]
	crop := masked && card.Capabilities.ImageMaskCrop
	if crop {
		params["mask_crop"] = json.RawMessage("true")
		delete(params, "size")
		delete(params, "width")
		delete(params, "height")
	}
	for i, ref := range job.References {
		item, ok := q.reference(ctx, job.AccountID, job.Kind, ref)
		if !ok {
			return job, q.lost(ctx, job.AccountID, job, ref)
		}
		if clipRole(ref.Role) || ref.Role == "song" {
			// Radiance reads a clip's, sound's or song's file as it is, taking a sound from its audio track.
			data, sound, err := q.files.Clip(ctx, item)
			if err != nil {
				return job, Reason{fmt.Sprintf("Studio could not read reference %d", i+1), err}
			}
			params[fields[i]], _ = json.Marshal("data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data))
			if ref.Role == "song" {
				if item.Kind == "video" && !sound {
					return job, Reason{Text: fmt.Sprintf("Reference %d has no sound", i+1)}
				}
				continue
			}
			// A clip's soundtrack goes with it to a model that reads sounds, unless it is muted.
			if n, ok := strings.CutPrefix(fields[i], "ref_video_"); ok && sound && !ref.Muted && card.Capabilities.VideoMaxRefAudios > 0 {
				params["ref_video_audio_"+n] = params[fields[i]]
			}
			params["task"] = json.RawMessage(`"ref2va"`)
			continue
		}
		// A picture showing its upscale is read as it is shown.
		if item.UpscaleID != nil {
			if shown, err := q.db.Media(ctx, job.AccountID, *item.UpscaleID); err == nil {
				item = shown
			}
		}
		// Radiance reads no EXIF orientation and needs no more pixels than the model makes.
		limit := card.Capabilities.ImageMaxPixels
		if crop && i == 0 {
			limit = 0
		}
		data, err := q.files.PNG(ctx, item, limit)
		if err != nil {
			return job, Reason{fmt.Sprintf("Studio could not read reference %d", i+1), err}
		}
		if masked && i == 0 {
			if first, err = png.DecodeConfig(bytes.NewReader(data)); err != nil {
				return job, Reason{"Studio could not read reference 1", err}
			}
		}
		url := "data:image/png;base64," + base64.StdEncoding.EncodeToString(data)
		switch fields[i] {
		case "images":
			images = append(images, map[string]string{"image_url": url})
		case "input_reference":
			params[fields[i]], _ = json.Marshal(map[string]string{"image_url": url})
		default:
			// A file part, which Radiance's video client sends as a multipart form.
			params[fields[i]], _ = json.Marshal(url)
			if strings.HasPrefix(fields[i], "ref_image_") {
				params["task"] = json.RawMessage(`"ref2va"`)
			}
		}
	}
	if len(images) > 0 {
		params["images"], _ = json.Marshal(images)
	}
	if raw, ok := params["mask"]; ok {
		if params["mask"], err = radianceMask(raw, image.Pt(first.Width, first.Height)); err != nil {
			return job, err
		}
	}
	job.Request, err = json.Marshal(params)
	return job, err
}
