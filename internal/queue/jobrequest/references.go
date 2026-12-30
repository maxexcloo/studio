package jobrequest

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
	"strings"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// fitSpoken fills in what each of an audio job's references says, as Radiance needs a transcript with
// each clip: the one given, else the words the clip was made from.
func (f Fitter) fitSpoken(ctx context.Context, account int64, job jobs.Job, params map[string]json.RawMessage) error {
	if job.Kind != "audio" {
		return nil
	}
	if len(job.References) == 0 {
		delete(params, "references")
		return nil
	}
	given := provenance.SpokenOf(params)
	spoken := make([]provenance.Spoken, len(job.References))
	for i, ref := range job.References {
		if i < len(given) {
			spoken[i].Text = strings.TrimSpace(given[i].Text)
		}
		if spoken[i].Text != "" {
			continue
		}
		item, err := f.db.Items.Media(ctx, account, ref.ID)
		if err != nil {
			return err
		}
		if spoken[i].Text = strings.TrimSpace(item.Prompt); spoken[i].Text == "" {
			return fmt.Errorf("%w: write what audio reference %d says, word for word", failures.ErrInvalidJob, i+1)
		}
	}
	var err error
	params["references"], err = json.Marshal(spoken)
	return err
}

// withSpoken adds an audio job's clips to its request, each beside its transcript. Radiance reads
// any format, so each goes as it is.
func (f Fitter) withSpoken(ctx context.Context, job jobs.Job, params map[string]json.RawMessage) error {
	spoken := provenance.SpokenOf(params)
	if len(spoken) != len(job.References) {
		return failures.ErrReference
	}
	for i, ref := range job.References {
		item, ok := f.reference(ctx, job.AccountID, job.Kind, ref)
		if !ok {
			return f.lost(ctx, job.AccountID, job, ref)
		}
		data, _, err := f.files.Clip(ctx, item)
		if err != nil {
			return failures.Reason{Text: fmt.Sprintf("Studio could not read reference %d", i+1), Err: err}
		}
		spoken[i].Audio = "data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data)
	}
	var err error
	params["references"], err = json.Marshal(spoken)
	return err
}

// defaultRoles is the role a reference plays when the job names none: an image job's are edit
// pictures, a video's is its first frame and an audio job's are clips whose voice it clones.
var defaultRoles = map[string]string{"audio": "reference", "image": "reference", "video": "start"}

// RoleReferences checks the job's references name media and gives each without a role the
// kind's default.
func RoleReferences(job *jobs.Job) error {
	fallback, known := defaultRoles[job.Kind]
	for i, ref := range job.References {
		if !known || ref.ID <= 0 {
			return failures.ErrReference
		}
		job.References[i].Role = cmp.Or(ref.Role, fallback)
	}
	return nil
}

// referenceFieldsFor checks a job's references against its model's card and names the field each
// fills. A video model whose card Studio has not seen takes a start picture only.
func (f Fitter) referenceFieldsFor(ctx context.Context, job jobs.Job) ([]string, error) {
	if len(job.References) == 0 {
		return nil, nil
	}
	if job.Kind != "audio" && job.Kind != "image" && job.Kind != "video" {
		return nil, failures.ErrReference
	}
	card, known, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return nil, err
	}
	if job.Kind == "audio" {
		return capability.AudioFields(job.References, card.Capabilities.AudioMaxReferences)
	}
	// Radiance refuses each edit on a model that edits no pictures, so none is queued.
	if job.Kind == "image" && job.Provider != provenance.ProviderCloud && known && !card.Capabilities.ImageEdit {
		return nil, fmt.Errorf("%w: this model edits no pictures; choose a model that edits", failures.ErrInvalidJob)
	}
	if limit := cmp.Or(int(card.Capabilities.ImageMaxRefs), capability.MaxReferences); job.Kind == "image" && len(job.References) > limit {
		return nil, fmt.Errorf("%w: this model takes up to %d references", failures.ErrInvalidJob, limit)
	}
	roles := make([]string, len(job.References))
	for i, ref := range job.References {
		roles[i] = ref.Role
	}
	inputs := capability.VideoInputsOf(card)
	// A cloud video starts and ends on pictures; the Cloud plugin sends each model those it takes.
	inputs.Keyframes = inputs.Keyframes || job.Provider == provenance.ProviderCloud
	return capability.ReferenceFields(job.Kind, roles, inputs)
}

func (f Fitter) validateReferences(ctx context.Context, account int64, job jobs.Job) error {
	if _, err := f.referenceFieldsFor(ctx, job); err != nil {
		return err
	}
	for _, ref := range job.References {
		if _, ok := f.reference(ctx, account, job.Kind, ref); !ok {
			return f.lost(ctx, account, job, ref)
		}
	}
	return nil
}

// lost is why a job can't have a reference: a run of an earlier item took it from that item, so a
// deleted one is that item's source.
func (f Fitter) lost(ctx context.Context, account int64, job jobs.Job, ref provenance.Reference) error {
	if job.ParentID != nil && *job.ParentID != ref.ID {
		if _, err := f.db.Items.Media(ctx, account, ref.ID); errors.Is(err, sql.ErrNoRows) {
			return failures.ErrSourceGone
		}
	}
	return failures.ErrReference
}

// SourceKept returns failures.ErrSourceGone once any picture or clip an item was made from is deleted, as a
// run of it needs them all.
func SourceKept(ctx context.Context, db *store.Store, account int64, item items.Media) error {
	for _, ref := range item.Settings.References {
		if _, err := db.Items.Media(ctx, account, ref.ID); errors.Is(err, sql.ErrNoRows) {
			return failures.ErrSourceGone
		} else if err != nil {
			return err
		}
	}
	return nil
}

// reference reads a reference's media when it is the account's and of the kind its role takes: a
// video for a clip or sound, audio or a video's soundtrack for a song, audio for an audio job, else a
// picture.
func (f Fitter) reference(ctx context.Context, account int64, kind string, ref provenance.Reference) (items.Media, bool) {
	item, err := f.db.Items.Media(ctx, account, ref.ID)
	want := "image"
	switch {
	case kind == "audio" || ref.Role == "song" && item.Kind == "audio":
		want = "audio"
	case ref.Role == "song" || capability.ClipRole(ref.Role):
		want = "video"
	}
	return item, err == nil && item.Kind == want
}

func (f Fitter) WithReferences(ctx context.Context, job jobs.Job) (jobs.Job, error) {
	if len(job.References) == 0 {
		return job, nil
	}
	var err error
	if ctx, err = withKnownCard(ctx, f.db, job.Model); err != nil {
		return job, err
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	fields, err := f.referenceFieldsFor(ctx, job)
	if err != nil {
		return job, err
	}
	if job.Kind == "audio" {
		if err := f.withSpoken(ctx, job, params); err != nil {
			return job, err
		}
		job.Request, err = json.Marshal(params)
		return job, err
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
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
		item, ok := f.reference(ctx, job.AccountID, job.Kind, ref)
		if !ok {
			return job, f.lost(ctx, job.AccountID, job, ref)
		}
		if capability.ClipRole(ref.Role) || ref.Role == "song" {
			// Radiance reads a clip's, sound's or song's file as it is, taking a sound from its audio track.
			data, sound, err := f.files.Clip(ctx, item)
			if err != nil {
				return job, failures.Reason{Text: fmt.Sprintf("Studio could not read reference %d", i+1), Err: err}
			}
			params[fields[i]], _ = json.Marshal("data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data))
			if ref.Role == "song" {
				if item.Kind == "video" && !sound {
					return job, failures.Reason{Text: fmt.Sprintf("Reference %d has no sound", i+1)}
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
			if shown, err := f.db.Items.Media(ctx, job.AccountID, *item.UpscaleID); err == nil {
				item = shown
			}
		}
		// Radiance reads no EXIF orientation and needs no more pixels than the model makes.
		limit := card.Capabilities.ImageMaxPixels
		if crop && i == 0 {
			limit = 0
		}
		data, err := f.files.PNG(ctx, item, limit)
		if err != nil {
			return job, failures.Reason{Text: fmt.Sprintf("Studio could not read reference %d", i+1), Err: err}
		}
		if masked && i == 0 {
			if first, err = png.DecodeConfig(bytes.NewReader(data)); err != nil {
				return job, failures.Reason{Text: "Studio could not read reference 1", Err: err}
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
