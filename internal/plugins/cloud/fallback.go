package cloud

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// Fallback offers a local job for a cloud job. Past the daily limit, the provider's account or
// billing limit or Grok's weekly credits it runs on the kind's local model, when the settings name
// one the account may use; what a person starts keeps the cloud model they chose through the daily
// limit and Grok's low credits. A job the cloud's moderation refused, and a failed one a person or
// the queue (once its retries are spent) asks for again locally, runs on a model the queue picks,
// whoever started it. The job keeps its references; the queue declines a model that can't take them.
func (p provider) Fallback(ctx context.Context, a store.Account, j store.Job, reason string) (store.Job, bool) {
	model := p.fallback[p.kind]
	// The queue picks the model for a job the cloud refused or one asked for again locally.
	picked := reason == queue.FallbackRefused || reason == queue.FallbackAsked
	if !picked && (!limited(j) && reason != "quota" || model == "" || p.db.CheckModel(ctx, a, model) != nil) {
		return j, false
	}
	request, err := localRequest(j)
	if err != nil {
		return j, false
	}
	return store.Job{Kind: p.kind, Provider: store.ProviderRadiance, Model: model, Request: request, References: j.References, Enhance: j.Enhance,
		Fallback: fallbackMessage(reason), ParentID: j.ParentID, SetID: j.SetID, SetTitle: j.SetTitle, GroupID: j.GroupID,
		Run: j.Run, Origin: j.Origin, OriginRef: j.OriginRef, OriginDetail: j.OriginDetail, Action: j.Action,
		UpscaleAfter: j.UpscaleAfter, AccountID: j.AccountID}, true
}

// refusal names why the cloud refused a job, or returns "" for a failure a rerun can't avoid.
func refusal(err error) string {
	var upstream *remote.Error
	if !errors.As(err, &upstream) {
		return ""
	}
	detail := strings.ToLower(upstream.Detail)
	switch {
	case upstream.Status == 402 || upstream.Status == 429 || radiance.IsBillingError(upstream.Status, upstream.Message, upstream.Detail):
		return "quota"
	case upstream.Status >= 400 && upstream.Status < 500 && upstream.Status != 401 &&
		(strings.Contains(detail, "moderat") || strings.Contains(detail, "policy") || strings.Contains(detail, "safety")):
		return queue.FallbackRefused
	}
	return ""
}

// userError maps raw upstream billing, quota, account or 502 gateway errors to neutral user-facing
// messages without leaking provider billing URLs, logging the raw detail server-side at WARN.
func userError(err error) error {
	var upstream *remote.Error
	if !errors.As(err, &upstream) {
		return err
	}
	switch {
	case radiance.IsBillingError(upstream.Status, upstream.Message, upstream.Detail):
		slog.Warn("Cloud provider billing or account error", "status", upstream.Status, "detail", radiance.Truncate(upstream.Detail, 500))
		return errors.New(radiance.BillingErrorMessage)
	case upstream.Status == 502 || upstream.Status == 503 || upstream.Status == 504:
		slog.Warn("Cloud provider gateway error", "status", upstream.Status, "detail", radiance.Truncate(upstream.Detail, 500))
		return errors.New(radiance.GatewayErrorMessage)
	}
	return err
}

// rerun refunds a job the cloud refused and moves it onto the kind's local model, keeping its ID
// and links. Without a fallback the job fails with the sanitised cloud error.
func (p provider) rerun(ctx context.Context, j store.Job, r *queue.Reporter, err error) error {
	reason := refusal(err)
	if reason == "" {
		return userError(err)
	}
	return p.rerunReason(ctx, j, r, reason, err)
}

// rerunReason refunds a failed cloud job and moves it onto the kind's local model when a fallback
// is configured and allowed; without a fallback it fails with the sanitised error.
func (p provider) rerunReason(ctx context.Context, j store.Job, r *queue.Reporter, reason string, err error) error {
	clean := userError(err)
	if refund := p.refund(ctx, j); refund != nil {
		return errors.Join(clean, refund)
	}
	moved, fallback := r.Fallback(ctx, j, reason)
	if !moved {
		failure := errors.Join(clean, fallback)
		if reason == queue.FallbackRefused {
			// The provider would refuse the prompt again.
			failure = queue.Permanent{Err: failure}
		}
		return refunded{failure}
	}
	if fallback != nil {
		return refunded{fallback}
	}
	return nil
}

// refund returns a refused job's cloud generations to the day it was charged to.
func (p provider) refund(ctx context.Context, j store.Job) error {
	if !limited(j) {
		return nil
	}
	day := j.CreatedAt / 86400000
	return p.db.Write(context.WithoutCancel(ctx), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(context.WithoutCancel(ctx), `UPDATE cloud_usage SET count=max(0,count-?) WHERE account_id=? AND day=?`, p.Credits(j), j.AccountID, day)
		return err
	})
}

// localRequest keeps what a Radiance model takes from a cloud request: prompt, negative, seed and
// size, from the aspect ratio when no size is set.
func localRequest(j store.Job) (json.RawMessage, error) {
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
		if ratio, ok := queue.Ratio(aspect); ok {
			out["size"], _ = json.Marshal(queue.Capabilities{}.Fit(ratio, queue.StandardPixels))
		}
	}
	var seconds float64
	if json.Unmarshal(in["duration"], &seconds) == nil && seconds > 0 && strings.HasSuffix(j.Kind, "video") {
		out["seconds"], _ = json.Marshal(strconv.FormatFloat(seconds, 'f', -1, 64))
	}
	return json.Marshal(out)
}

// fallbackMessage says why a cloud job ran on a local model instead; the job names the model.
func fallbackMessage(reason string) string {
	switch reason {
	case queue.FallbackRefused:
		return "Grok refused, so it ran locally"
	case "credits":
		return "Grok's weekly credits are nearly used, so it ran locally"
	case "failed", queue.FallbackAsked:
		return "Cloud model failed, so it ran locally"
	}
	return "Cloud limit reached, so it ran locally"
}
