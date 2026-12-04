package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

type AccountProvider interface {
	Authorize(context.Context, store.Account, string) error
	Admit(context.Context, *sql.Tx, store.Job) error
}

var ErrInvalidJob = errors.New("invalid generation request")

var ErrDailyLimit = errors.New("your daily cloud generation limit has been reached")

type Defaults func(context.Context, store.Account, string, string) (map[string]json.RawMessage, error)

var ErrAdapterAccess = errors.New("your account does not have access to LoRAs")

func (q *Queue) SetDefaults(defaults Defaults) { q.defaults = defaults }

func (q *Queue) Admit(ctx context.Context, a store.Account, job store.Job) (store.Job, error) {
	if provider, ok := q.providers[job.Kind].(AccountProvider); ok {
		if err := provider.Authorize(ctx, a, job.Model); err != nil {
			return job, err
		}
	} else if err := q.db.CheckModel(ctx, a, job.Model); err != nil {
		return job, err
	}
	params := map[string]json.RawMessage{}
	if q.defaults != nil {
		settings, err := q.defaults(ctx, a, job.Model, job.Kind)
		if err != nil {
			return job, err
		}
		maps.Copy(params, settings)
	}
	var supplied map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &supplied); err != nil {
		return job, err
	}
	maps.Copy(params, supplied)
	if !a.Access.Features["loras"] {
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if hasAdapter(params["lora"]) || hasAdapter(params["loras"]) || strings.Contains(strings.ToLower(prompt), "<lora:") {
			return job, ErrAdapterAccess
		}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return job, err
	}
	job.AccountID, job.Request = a.ID, body
	return q.Create(ctx, job)
}

func hasAdapter(raw json.RawMessage) bool {
	switch string(raw) {
	case "", "null", `""`, "[]", "{}":
		return false
	default:
		return true
	}
}
