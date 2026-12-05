package queue

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrReference = errors.New("choose available image references owned by this account")

// MaxReferences is how many reference images an image job takes; a video takes one.
const MaxReferences = 4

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
