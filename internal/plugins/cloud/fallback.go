package cloud

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Fallback offers a local job for a cloud job: past the provider's account or billing limit or
// Grok's weekly credits, refused by the cloud's moderation, or failed and asked for again locally
// by a person or the queue (once its retries are spent). What a person starts keeps the cloud
// model they chose through Grok's low credits. It names the
// local model the cloud model's Library record gives, which the queue tries first, then picks one
// itself. The job keeps its references; the queue declines a model that can't take them.
func (p provider) Fallback(ctx context.Context, _ accounts.Account, j jobs.Job, reason string) (jobs.Job, bool) {
	asked := reason == queue.FallbackRefused || reason == queue.FallbackAsked
	if !asked && !limited(j) && reason != "quota" {
		return j, false
	}
	model := modelrecords.Fallback(ctx, p.db, j.Model)
	request, err := localRequest(j)
	if err != nil {
		return j, false
	}
	return jobs.Job{Kind: p.kind, Provider: provenance.ProviderRadiance, Model: model, Request: request, References: j.References, Enhance: j.Enhance,
		Fallback: fallbackMessage(reason), ParentID: j.ParentID, SetID: j.SetID, SetTitle: j.SetTitle, GroupID: j.GroupID,
		Run: j.Run, Origin: j.Origin, OriginRef: j.OriginRef, OriginDetail: j.OriginDetail, Action: j.Action,
		UpscaleAfter: j.UpscaleAfter, Characters: j.Characters, AccountID: j.AccountID}, true
}

// refusal names why the cloud refused a job, or returns "" for a failure a rerun can't avoid.
func refusal(err error) string {
	upstream, ok := errors.AsType[*remote.Error](err)
	if !ok {
		return ""
	}
	switch {
	case upstream.Status == 402 || upstream.Status == 429 || radiance.IsBillingError(upstream.Status, upstream.Message, upstream.Detail):
		return "quota"
	case upstream.Status >= 400 && upstream.Status < 500 && upstream.Status != 401 && upstream.Status != 404 && radiance.RefusesContent(upstream.Detail):
		return queue.FallbackRefused
	}
	return ""
}

// userError maps raw upstream billing, quota, account, auth, gateway or internal errors to neutral
// user-facing messages without leaking provider URLs, paths or credentials, logging raw detail at WARN.
func userError(err error) error {
	upstream, ok := errors.AsType[*remote.Error](err)
	if !ok {
		return err
	}
	switch {
	case radiance.IsBillingError(upstream.Status, upstream.Message, upstream.Detail):
		slog.Warn("Cloud provider billing or account error", "status", upstream.Status, "detail", wording.Truncate(upstream.Detail, 500))
		return failures.Reason{Text: radiance.BillingErrorMessage}
	case upstream.Status == 502 || upstream.Status == 503 || upstream.Status == 504:
		slog.Warn("Cloud provider gateway error", "status", upstream.Status, "detail", wording.Truncate(upstream.Detail, 500))
		return failures.Reason{Text: radiance.GatewayErrorMessage}
	case upstream.Status == 401:
		slog.Warn("Cloud provider authentication error", "status", upstream.Status, "detail", wording.Truncate(upstream.Detail, 500))
		return failures.Reason{Text: "The cloud provider refused Studio's credentials"}
	case upstream.Status >= 500:
		slog.Warn("Cloud provider error", "status", upstream.Status, "detail", wording.Truncate(upstream.Detail, 500))
		return failures.Reason{Text: "The cloud provider could not complete this request"}
	case upstream.Status >= 400 && upstream.Status < 500:
		said := cmp.Or(wording.Truncate(radiance.SafeMessage(upstream.Message), 240), "no reason given")
		if refusal(err) == queue.FallbackRefused {
			return fmt.Errorf("%w: %s", failures.ErrContent, said)
		}
		slog.Warn("Cloud provider refusal", "status", upstream.Status, "detail", wording.Truncate(upstream.Detail, 500))
		return failures.Reason{Text: "The cloud provider refused this request — check its settings", Err: errors.New(said)}
	}
	return err
}

// rerun moves a job the cloud refused onto a local model, keeping its ID and links. Where no local model takes it, the job fails with the sanitised cloud error.
func (p provider) rerun(ctx context.Context, j jobs.Job, r *queue.Reporter, err error) error {
	reason := refusal(err)
	if reason == "" {
		// The sanitised error loses the status that says the request would be refused again.
		if upstream, ok := errors.AsType[*remote.Error](err); ok && (upstream.Status == http.StatusBadRequest || upstream.Status == http.StatusUnprocessableEntity) {
			return failures.Permanent{Err: userError(err)}
		}
		return userError(err)
	}
	return p.rerunReason(ctx, j, r, reason, err)
}

// rerunReason moves a failed cloud job onto a local model; where none takes it, the job fails with
// the sanitised error.
func (p provider) rerunReason(ctx context.Context, j jobs.Job, r *queue.Reporter, reason string, err error) error {
	moved, fallback := r.Fallback(ctx, j, reason)
	if moved {
		return fallback
	}
	failure := errors.Join(userError(err), fallback)
	if reason == queue.FallbackRefused {
		// The provider would refuse the prompt again.
		failure = failures.Permanent{Err: failure}
	}
	return failure
}

// localRequest keeps what a Radiance model takes from a cloud request: prompt, negative, seed and
// size, from the aspect ratio when no size is set. A clip keeps its shape alone, on the model's own
// canvas, as the size beside a cloud clip's shape is Studio's own.
func localRequest(j jobs.Job) (json.RawMessage, error) {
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
	var aspect, size string
	_ = json.Unmarshal(in["aspect_ratio"], &aspect)
	_ = json.Unmarshal(in["size"], &size)
	ratio, shaped := capability.Ratio(aspect)
	if strings.HasSuffix(j.Kind, "video") {
		if width, height := radiance.Size(size); !shaped && width > 0 && height > 0 {
			aspect, shaped = radiance.Aspect(width, height), true
		}
		delete(out, "size")
		if shaped {
			out["target"], _ = json.Marshal(map[string]string{"aspect_ratio": aspect})
		}
	} else if size == "" && shaped {
		out["size"], _ = json.Marshal(capability.Set{}.Fit(ratio, capability.StandardPixels))
	}
	var seconds float64
	if json.Unmarshal(in["duration"], &seconds) == nil && seconds > 0 && strings.HasSuffix(j.Kind, "video") {
		out["seconds"], _ = json.Marshal(strconv.FormatFloat(seconds, 'f', -1, 64))
	}
	return json.Marshal(out)
}

// fallbackMessage says why a cloud job switched to a local model; the queue names the model.
func fallbackMessage(reason string) string {
	switch reason {
	case queue.FallbackRefused:
		return queue.AfterRefusal
	case queue.FallbackAsked:
		return queue.AfterFailure
	}
	return queue.AtCloudLimit
}
