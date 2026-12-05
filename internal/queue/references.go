package queue

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var ErrReference = errors.New("choose available image references owned by this account")

// MaxReferences is how many reference images an image job takes.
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
	if json.Unmarshal(raw, &ids) != nil || kind != "image" && kind != "video" || kind == "image" && len(ids) > MaxReferences {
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

// referenceFields names the Radiance field each reference fills, from its role and the model's
// card. An image job's references are edit pictures (images). A video model whose card counts
// reference images reads references only as file parts: a first and last frame (first_frame,
// last_frame) or reference images (ref_image_N), not both. Any other video model takes one first
// frame (input_reference). Legacy's style role has nothing to map to.
func referenceFields(kind string, roles []string, referenceImages int, noPicture bool) ([]string, error) {
	fields := make([]string, len(roles))
	count := map[string]int{}
	for i, role := range roles {
		count[role]++
		switch {
		case kind == "image" && role == "reference":
			fields[i] = "images"
		case kind == "video" && role == "start" && referenceImages == 0 && noPicture:
			return nil, fmt.Errorf("%w: this model makes video from text only, not from a picture", ErrInvalidJob)
		case kind == "video" && role == "start" && count[role] == 1 && referenceImages == 0:
			fields[i] = "input_reference"
		case kind == "video" && role == "start" && count[role] == 1:
			fields[i] = "first_frame"
		case kind == "video" && role == "end" && count[role] == 1 && referenceImages > 0:
			fields[i] = "last_frame"
		case kind == "video" && role == "reference" && count[role] <= referenceImages:
			fields[i] = "ref_image_" + strconv.Itoa(count[role])
		case kind == "image":
			return nil, fmt.Errorf("%w: Radiance takes image references only in the \"reference\" role", ErrInvalidJob)
		case referenceImages == 0:
			return nil, fmt.Errorf("%w: this model takes one video reference, in the \"start\" role", ErrInvalidJob)
		default:
			return nil, fmt.Errorf("%w: this model takes one \"start\" and one \"end\" video reference, or up to %d in the \"reference\" role", ErrInvalidJob, referenceImages)
		}
	}
	if count["reference"] > 0 && count["start"]+count["end"] > 0 {
		return nil, fmt.Errorf("%w: Radiance takes a video's \"start\" and \"end\" references or its \"reference\" ones, not both", ErrInvalidJob)
	}
	return fields, nil
}

// referenceImages is how many reference images a video model's last resident card takes, or 0
// for a model Studio has not seen resident, and whether that card says the model cannot start
// from a picture.
func (q *Queue) referenceImages(ctx context.Context, kind, model string) (int, bool, error) {
	if kind != "video" {
		return 0, false, nil
	}
	known, err := q.db.KnownModels(ctx)
	if err != nil {
		return 0, false, err
	}
	var card radiance.Model
	if raw := known[model].Capabilities; raw != nil {
		_ = json.Unmarshal(raw, &card.Capabilities)
	}
	cond := card.Capabilities.VideoImageCond
	return card.Capabilities.VideoMaxRefs, cond != nil && !*cond, nil
}

// referenceFieldsFor checks a job's references against its model's card and names the field each
// fills.
func (q *Queue) referenceFieldsFor(ctx context.Context, kind, model string, params map[string]json.RawMessage) ([]int64, []string, error) {
	ids, roles, err := references(kind, params)
	if err != nil || len(ids) == 0 {
		return nil, nil, err
	}
	images, noPicture, err := q.referenceImages(ctx, kind, model)
	if err != nil {
		return nil, nil, err
	}
	fields, err := referenceFields(kind, roles, images, noPicture)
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
	job.Request, err = json.Marshal(params)
	return job, err
}
