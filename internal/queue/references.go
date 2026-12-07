package queue

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrReference = errors.New("choose available image references owned by this account")

// MaxReferences is how many reference images an image job takes when its model's card doesn't say.
const MaxReferences = 4

// defaultRoles is the role a reference plays when the job names none: an image job's are edit
// pictures and a video's is its first frame.
var defaultRoles = map[string]string{"image": "reference", "video": "start"}

// plainReferences turns references given as {id, role?, strength?} into the bare IDs Studio
// stores, keeping their roles in referenceRoles when any differs from the kind's default and
// refusing a strength Radiance cannot honour rather than dropping it.
func plainReferences(kind string, params map[string]json.RawMessage) error {
	var items []json.RawMessage
	if raw, ok := params["referenceIds"]; !ok || json.Unmarshal(raw, &items) != nil {
		return nil
	}
	fallback, known := defaultRoles[kind]
	roles := make([]string, len(items))
	if raw, ok := params["referenceRoles"]; !known || ok && (json.Unmarshal(raw, &roles) != nil || len(roles) != len(items)) {
		return ErrReference
	}
	ids := make([]int64, len(items))
	plain := true
	for i, item := range items {
		if roles[i] == "" {
			roles[i] = fallback
		}
		if json.Unmarshal(item, &ids[i]) != nil {
			var ref struct {
				ID       int64    `json:"id"`
				Role     string   `json:"role"`
				Strength *float64 `json:"strength"`
			}
			decoder := json.NewDecoder(bytes.NewReader(item))
			decoder.DisallowUnknownFields()
			if decoder.Decode(&ref) != nil {
				return ErrReference
			}
			if ref.Strength != nil {
				return fmt.Errorf("%w: Radiance takes no per-reference strength", ErrInvalidJob)
			}
			ids[i] = ref.ID
			if ref.Role != "" {
				roles[i] = ref.Role
			}
		}
		plain = plain && roles[i] == fallback
	}
	params["referenceIds"], _ = json.Marshal(ids)
	delete(params, "referenceRoles")
	if !plain {
		params["referenceRoles"], _ = json.Marshal(roles)
	}
	return nil
}

// references reads a job's reference IDs and the role each plays.
func references(kind string, params map[string]json.RawMessage) ([]int64, []string, error) {
	raw, ok := params["referenceIds"]
	if !ok {
		return nil, nil, nil
	}
	var ids []int64
	if json.Unmarshal(raw, &ids) != nil || kind != "image" && kind != "video" {
		return nil, nil, ErrReference
	}
	for _, id := range ids {
		if id <= 0 {
			return nil, nil, ErrReference
		}
	}
	roles := make([]string, len(ids))
	if raw, ok := params["referenceRoles"]; ok && (json.Unmarshal(raw, &roles) != nil || len(roles) != len(ids)) {
		return nil, nil, ErrReference
	}
	for i := range roles {
		if roles[i] == "" {
			roles[i] = defaultRoles[kind]
		}
	}
	return ids, roles, nil
}

// videoInputs is what a video model's card says it reads: keyframes (first_frame and last_frame
// file parts), reference images (ref_image_N under ref2va) and, unless the card says otherwise, a
// start picture (input_reference).
type videoInputs struct {
	images    int
	keyframes bool
	noPicture bool
}

func videoInputsOf(m radiance.Model) videoInputs {
	c := m.Capabilities
	// Cards from before video_keyframes: a model that takes reference images has the encoder that
	// keyframes need.
	keyframes := c.VideoMaxRefs > 0
	if c.VideoKeyframes != nil {
		keyframes = *c.VideoKeyframes
	}
	return videoInputs{images: c.VideoMaxRefs, keyframes: keyframes, noPicture: c.VideoImageCond != nil && !*c.VideoImageCond}
}

// referenceFields names the Radiance field each reference fills, from its role and the model's
// card. An image job's references are edit pictures (images). A video's start is a first_frame
// for a keyframe model and otherwise input_reference; its end is a last_frame; its references are
// ref_image_N. Keyframes and reference images don't mix. Legacy's style role has nothing to map to.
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
		case kind == "image":
			return nil, fmt.Errorf("%w: Radiance takes image references only in the \"reference\" role", ErrInvalidJob)
		default:
			return nil, fmt.Errorf("%w: this model takes %s", ErrInvalidJob, video.describe())
		}
	}
	if count["reference"] > 0 && count["start"]+count["end"] > 0 {
		return nil, fmt.Errorf("%w: Radiance takes a video's \"start\" and \"end\" references or its \"reference\" ones, not both", ErrInvalidJob)
	}
	return fields, nil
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
	if len(takes) == 0 {
		return "no video references"
	}
	return strings.Join(takes, ", or ")
}

// knownCard reads the model's last card Radiance listed, and whether Studio has seen one.
func (q *Queue) knownCard(ctx context.Context, model string) (radiance.Model, bool, error) {
	var card radiance.Model
	known, err := q.db.KnownModels(ctx)
	if err != nil {
		return card, false, err
	}
	raw := known[model].Capabilities
	if raw == nil {
		return card, false, nil
	}
	return card, true, json.Unmarshal(raw, &card.Capabilities)
}

// referenceFieldsFor checks a job's references against its model's card and names the field each
// fills. A video model whose card Studio has not seen takes a start picture only.
func (q *Queue) referenceFieldsFor(ctx context.Context, kind, model string, params map[string]json.RawMessage) ([]int64, []string, error) {
	ids, roles, err := references(kind, params)
	if err != nil || len(ids) == 0 {
		return nil, nil, err
	}
	card, _, err := q.knownCard(ctx, model)
	if err != nil {
		return nil, nil, err
	}
	if limit := cmp.Or(card.Capabilities.ImageMaxRefs, MaxReferences); kind == "image" && len(ids) > limit {
		return nil, nil, fmt.Errorf("%w: this model takes up to %d references", ErrInvalidJob, limit)
	}
	fields, err := referenceFields(kind, roles, videoInputsOf(card))
	return ids, fields, err
}

func (q *Queue) validateReferences(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) error {
	ids, _, err := q.referenceFieldsFor(ctx, job.Kind, job.Model, params)
	if err != nil {
		return err
	}
	for _, id := range ids {
		item, err := q.db.Media(ctx, account, id)
		if err != nil || item.Kind != "image" || item.DeletedAt != nil {
			return ErrReference
		}
	}
	return nil
}

func (q *Queue) withReferences(ctx context.Context, job store.Job) (store.Job, error) {
	var params map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &params); err != nil {
		return job, err
	}
	if _, set := params["referenceIds"]; !set {
		return job, nil
	}
	ids, fields, err := q.referenceFieldsFor(ctx, job.Kind, job.Model, params)
	if err != nil {
		return job, err
	}
	delete(params, "referenceIds")
	delete(params, "referenceRoles")
	images := []map[string]string{}
	const maxReference = 8 << 20
	remaining := maxReference
	for i, id := range ids {
		item, err := q.db.Media(ctx, job.AccountID, id)
		if err != nil || item.Kind != "image" || item.DeletedAt != nil {
			return job, ErrReference
		}
		file, err := q.files.Open(item, false)
		if err != nil {
			return job, ErrReference
		}
		data, err := io.ReadAll(io.LimitReader(file, int64(remaining)+1))
		file.Close()
		if err != nil || len(data) > remaining {
			return job, ErrReference
		}
		remaining -= len(data)
		url := "data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data)
		switch fields[i] {
		case "images":
			images = append(images, map[string]string{"image_url": url})
		case "input_reference":
			params[fields[i]], _ = json.Marshal(map[string]string{"image_url": url})
		default:
			// A file part, which Radiance's video client sends as a multipart form.
			params[fields[i]], _ = json.Marshal(url)
			if fields[i] == "ref_image_1" {
				params["task"] = json.RawMessage(`"ref2va"`)
			}
		}
	}
	if len(images) > 0 {
		params["images"], _ = json.Marshal(images)
	}
	if raw, ok := params["mask"]; ok {
		if params["mask"], err = radianceMask(raw); err != nil {
			return job, err
		}
	}
	job.Request, err = json.Marshal(params)
	return job, err
}
