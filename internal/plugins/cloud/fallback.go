package cloud

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// Fallback offers the kind's local model for a cloud job, when the settings name one the account
// may use, so Dream and chats keep running past the daily limit, a refusal or Grok's weekly credits.
func (p provider) Fallback(ctx context.Context, a store.Account, j store.Job, reason string) (store.Job, bool) {
	model := p.fallback[p.kind]
	if model == "" || p.db.CheckModel(ctx, a, model) != nil {
		return j, false
	}
	request, err := localRequest(j, model, reason)
	if err != nil {
		return j, false
	}
	return store.Job{Kind: p.kind, Provider: store.ProviderRadiance, Model: model, Request: request, ParentID: j.ParentID, ResultSet: j.ResultSet,
		StagedSet: j.StagedSet, AccountID: j.AccountID}, true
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

// rerun refunds a job the cloud refused and moves it onto the kind's local model, keeping its ID
// and links. Without a fallback the job fails with the cloud's error.
func (p provider) rerun(ctx context.Context, j store.Job, r *queue.Reporter, err error) error {
	reason := refusal(err)
	if reason == "" {
		return err
	}
	if refund := p.refund(ctx, j); refund != nil {
		return errors.Join(err, refund)
	}
	moved, fallback := r.Fallback(ctx, j, reason)
	if !moved {
		return errors.Join(err, fallback)
	}
	return fallback
}

// refund returns a refused job's cloud generations to the day it was charged to.
func (p provider) refund(ctx context.Context, j store.Job) error {
	day := time.UnixMilli(j.CreatedAt).UTC().Format(time.DateOnly)
	return p.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE cloud_usage SET count=max(0,count-?) WHERE account_id=? AND day=?`, p.Credits(j), j.AccountID, day)
		return err
	})
}

// localRequest keeps what a Radiance model takes from a cloud request (prompt, negative, seed and
// size, from the aspect ratio when no size is set) and records the cloud model it replaces.
func localRequest(j store.Job, model, reason string) (json.RawMessage, error) {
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
	var aspect string
	if _, sized := out["size"]; !sized && json.Unmarshal(in["aspect_ratio"], &aspect) == nil {
		if size, ok := sizeFor(aspect); ok {
			out["size"], _ = json.Marshal(size)
		}
	}
	var seconds float64
	if json.Unmarshal(in["duration"], &seconds) == nil && seconds > 0 && strings.HasSuffix(j.Kind, "video") {
		out["seconds"], _ = json.Marshal(strconv.FormatFloat(seconds, 'f', -1, 64))
	}
	message := "Cloud limit reached, ran locally on " + model
	switch reason {
	case "moderation":
		message = "Grok refused, ran on " + model
	case "credits":
		message = "Grok's weekly credits are nearly used, ran locally on " + model
	}
	out["fallbackFrom"], _ = json.Marshal(map[string]string{"model": j.Model, "reason": reason, "message": message})
	return json.Marshal(out)
}

// sizeFor keeps an aspect ratio such as 16:9 at about one megapixel, in multiples of 16.
func sizeFor(aspect string) (string, bool) {
	w, h, ok := strings.Cut(aspect, ":")
	x, errX := strconv.ParseFloat(w, 64)
	y, errY := strconv.ParseFloat(h, 64)
	if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
		return "", false
	}
	round := func(v float64) int { return max(16, int(math.Round(v/16))*16) }
	const area = 1024 * 1024
	return fmt.Sprintf("%dx%d", round(math.Sqrt(area*x/y)), round(math.Sqrt(area*y/x))), true
}
