package queue

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrReference = errors.New("choose available image references owned by this account")

// MaxReferences is how many reference images an image job takes; a video takes one.
const MaxReferences = 4

// referenceRoles is the one role each kind's references play in a Radiance request: an image job's
// are edit pictures (images) and a video's is its first frame (input_reference). Legacy's other
// slot roles, end and style, and a style's strength have nothing to map to: Radiance has no style
// picture or per-reference strength, and takes a video's last frame (last_frame) and reference
// media (ref_image_N) only as form file parts, which Studio does not send.
var referenceRoles = map[string]string{"image": "reference", "video": "start"}

// plainReferences turns references given as {id, role?, strength?} into the bare IDs Studio
// stores, refusing a role or strength Radiance cannot honour rather than dropping it.
func plainReferences(kind string, params map[string]json.RawMessage) error {
	var items []json.RawMessage
	if raw, ok := params["referenceIds"]; !ok || json.Unmarshal(raw, &items) != nil {
		return nil
	}
	ids := make([]int64, len(items))
	for i, item := range items {
		if json.Unmarshal(item, &ids[i]) == nil {
			continue
		}
		var ref struct {
			ID       int64    `json:"id"`
			Role     string   `json:"role"`
			Strength *float64 `json:"strength"`
		}
		decoder := json.NewDecoder(bytes.NewReader(item))
		decoder.DisallowUnknownFields()
		role, known := referenceRoles[kind]
		if !known || decoder.Decode(&ref) != nil {
			return ErrReference
		}
		if ref.Role != "" && ref.Role != role {
			return fmt.Errorf("%w: Radiance takes %s references only in the %q role", ErrInvalidJob, kind, role)
		}
		if ref.Strength != nil {
			return fmt.Errorf("%w: Radiance takes no per-reference strength", ErrInvalidJob)
		}
		ids[i] = ref.ID
	}
	params["referenceIds"], _ = json.Marshal(ids)
	return nil
}

func referenceIDs(kind string, params map[string]json.RawMessage) ([]int64, error) {
	raw, ok := params["referenceIds"]
	if !ok {
		return nil, nil
	}
	var ids []int64
	if json.Unmarshal(raw, &ids) != nil || kind != "image" && kind != "video" || len(ids) > MaxReferences || kind == "video" && len(ids) > 1 {
		return nil, ErrReference
	}
	for _, id := range ids {
		if id <= 0 {
			return nil, ErrReference
		}
	}
	return ids, nil
}

func (q *Queue) validateReferences(ctx context.Context, account int64, kind string, params map[string]json.RawMessage) error {
	ids, err := referenceIDs(kind, params)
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
	ids, err := referenceIDs(job.Kind, params)
	if err != nil {
		return job, err
	}
	delete(params, "referenceIds")
	refs := make([]map[string]string, 0, len(ids))
	const maxReference = 8 << 20
	remaining := maxReference
	for _, id := range ids {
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
		refs = append(refs, map[string]string{"image_url": "data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data)})
	}
	if len(refs) > 0 {
		if job.Kind == "video" {
			params["input_reference"], _ = json.Marshal(refs[0])
		} else {
			params["images"], _ = json.Marshal(refs)
		}
	}
	job.Request, err = json.Marshal(params)
	return job, err
}
