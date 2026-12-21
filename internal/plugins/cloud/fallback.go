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

// Fallback offers the kind's local model for a limited cloud job, when the settings name one the
// account may use, so Dream, chats and MCP keep running past the daily limit, a refusal or Grok's
// weekly credits. A person may also ask for any failed cloud job again locally, with its pictures.
func (p provider) Fallback(ctx context.Context, a store.Account, j store.Job, reason string) (store.Job, bool) {
	model := p.fallback[p.kind]
	asked := reason == queue.FallbackAsked
	if !limited(j) && !asked || model == "" || p.db.CheckModel(ctx, a, model) != nil {
		return j, false
	}
	request, err := localRequest(j)
	if err != nil {
		return j, false
	}
	var references []store.Reference
	if asked {
		references = j.References
	}
	return store.Job{Kind: p.kind, Provider: store.ProviderRadiance, Model: model, Request: request, References: references, Enhance: j.Enhance,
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
		return "moderation"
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
		return refunded{errors.Join(clean, fallback)}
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
		if size, ok := sizeFor(aspect); ok {
			out["size"], _ = json.Marshal(size)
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
	case "moderation":
		return "Grok refused, so it ran locally"
	case "credits":
		return "Grok's weekly credits are nearly used, so it ran locally"
	case "failed", queue.FallbackAsked:
		return "Cloud video failed, so it ran locally"
	}
	return "Cloud limit reached, so it ran locally"
}

// sizeFor keeps an aspect ratio such as 16:9 at the standard canvas.
func sizeFor(aspect string) (string, bool) {
	w, h, ok := strings.Cut(aspect, ":")
	x, errX := strconv.ParseFloat(w, 64)
	y, errY := strconv.ParseFloat(h, 64)
	if !ok || errX != nil || errY != nil || x <= 0 || y <= 0 || x/y > 4 || y/x > 4 {
		return "", false
	}
	return queue.Capabilities{}.Fit(x/y, queue.StandardPixels), true
}
