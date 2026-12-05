package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// Fallback sends a cloud job to the kind's local model once the account has used its daily cloud
// generations, so Dream and chats keep running past the limit.
func (p provider) Fallback(ctx context.Context, a store.Account, j store.Job) (store.Job, error) {
	model := p.fallback[p.kind]
	if model == "" || !a.Access.Features["cloudModels"] || !a.AllowsModel(model) {
		return j, nil
	}
	q, err := p.quota(ctx, a.ID, time.Now().UTC())
	if err != nil || q.Used+p.Credits(j) <= q.Limit {
		return j, err
	}
	request, err := localRequest(j, "limit")
	if err != nil {
		return j, err
	}
	j.Kind, j.Model, j.Request = p.kind, model, request
	return j, nil
}

// refusal names why the cloud refused a job, or returns "" for a failure a rerun can't avoid.
func refusal(err error) string {
	var upstream *remote.Error
	if !errors.As(err, &upstream) {
		return ""
	}
	detail := strings.ToLower(upstream.Detail)
	switch {
	case upstream.Status == 402 || upstream.Status == 429:
		return "quota"
	case upstream.Status >= 400 && upstream.Status < 500 && upstream.Status != 401 &&
		(strings.Contains(detail, "moderat") || strings.Contains(detail, "policy") || strings.Contains(detail, "safety")):
		return "moderation"
	}
	return ""
}

// rerun moves a job the cloud refused onto the kind's local model, keeping its ID and links.
func (p provider) rerun(ctx context.Context, j store.Job, r *queue.Reporter, err error) error {
	reason, model := refusal(err), p.fallback[p.kind]
	if reason == "" || model == "" {
		return err
	}
	a, lookup := p.db.EnabledAccount(ctx, j.AccountID)
	if lookup != nil || p.db.CheckModel(ctx, a, model) != nil {
		return err
	}
	request, lookup := localRequest(j, reason)
	if lookup != nil {
		return err
	}
	return r.Fallback(ctx, p.kind, model, request)
}

// localRequest keeps the prompt, seed and size a Radiance model takes and records the cloud
// model it replaces.
func localRequest(j store.Job, reason string) (json.RawMessage, error) {
	var in map[string]json.RawMessage
	if err := json.Unmarshal(j.Request, &in); err != nil {
		return nil, err
	}
	out := map[string]json.RawMessage{}
	for _, key := range []string{"prompt", "negative_prompt", "seed", "size"} {
		if value, ok := in[key]; ok {
			out[key] = value
		}
	}
	var seconds float64
	if json.Unmarshal(in["duration"], &seconds) == nil && seconds > 0 && strings.HasSuffix(j.Kind, "video") {
		out["seconds"], _ = json.Marshal(strconv.FormatFloat(seconds, 'f', -1, 64))
	}
	out["fallbackFrom"], _ = json.Marshal(map[string]string{"model": j.Model, "reason": reason})
	return json.Marshal(out)
}
