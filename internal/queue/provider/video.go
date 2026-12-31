package provider

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
)

type videoProvider struct {
	client   *radiance.Client
	db       *store.Store
	files    *media.Files
	interval time.Duration
}

func (p videoProvider) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	request, err := jobrequest.RadianceParams(job)
	if err != nil {
		return err
	}
	reason := fleet.HoldReason(p.client, p.db.Models, cmp.Or(job.Member, job.Model))
	parts := jobrequest.ClipParts(request)
	delete(request, jobrequest.PartsField)
	if len(parts) > 0 {
		return p.runParts(ctx, job, request, parts, reporter, reason)
	}
	submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
		return p.start(ctx, job, request, func(sent map[string]json.RawMessage) error {
			prompt, _ := prompthistory.Words(sent)
			return reporter.Sending(ctx, job, prompt)
		})
	})
	id := job.RadianceID
	if id == "" {
		if id, err = submit(); err != nil {
			return err
		}
	}
	return followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(video radiance.Video) (items.Media, error) {
		duration, _ := strconv.ParseFloat(video.Seconds, 64)
		return result(job, request, "video", "video/mp4", video.Size, duration, video.Seed, "")
	})
}

// start sends a video request, once sending has recorded it. A model's card states its fixed schedule
// only once the model has opened, so a job admitted before then may name a step count, which it goes
// again without.
func (p videoProvider) start(ctx context.Context, job jobs.Job, request map[string]json.RawMessage, sending func(sent map[string]json.RawMessage) error) (radiance.Video, error) {
	sent, err := p.alignFrames(ctx, job, request)
	if err != nil {
		return radiance.Video{}, err
	}
	// Radiance otherwise stretches the first frame to the video's own size, a step or two off the picture's
	// shape, while it crops the last one, so the two never matched. An extension is stretched back to its
	// clip's size as it is joined on, so the frame it starts from is stretched too.
	if sent["first_frame"] != nil && job.Action != "extend" {
		sent = maps.Clone(sent)
		sent["first_frame_mode"] = json.RawMessage(`"center"`)
	}
	if err := sending(sent); err != nil {
		return radiance.Video{}, err
	}
	video, err := p.client.StartVideo(ctx, sent)
	if !radiance.FixedSteps(err) {
		return video, err
	}
	// The result's settings come from request, so it drops them too.
	delete(request, "num_inference_steps")
	delete(sent, "num_inference_steps")
	return p.client.StartVideo(ctx, sent)
}

// alignFrames is the request sent for a clip with a start or end picture on a model that takes its
// prompts in sections: its prompt led by the line for those pictures (h3.Aligned). The job and
// its result keep the prompt as written; Prompt History says what was sent.
func (p videoProvider) alignFrames(ctx context.Context, job jobs.Job, request map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	var start, end bool
	var refImages int
	for _, ref := range job.References {
		switch ref.Role {
		case "start":
			start = true
		case "end":
			end = true
		case "reference":
			refImages++
		}
	}
	if !start && !end {
		return request, nil
	}
	cards, err := fleet.Cards(ctx, p.client)
	if err != nil {
		return nil, err
	}
	listed := slices.Collect(maps.Values(cards))
	var prompting models.Prompting
	if p.client.Fits != nil {
		if prompting, err = p.client.Fits.Prompting(ctx, radiance.Kin(listed, job.Model)); err != nil {
			return nil, err
		}
	}
	return frameLine(cards[job.Model], prompting, start, end, refImages, request), nil
}

func frameLine(card radiance.Model, prompting models.Prompting, start, end bool, refImages int, request map[string]json.RawMessage) map[string]json.RawMessage {
	if prompting.Format != h3.Sections {
		return request
	}
	var seconds float64
	if end {
		var ok bool
		if seconds, ok = clipSeconds(card, request["seconds"]); !ok {
			return request
		}
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	sent := maps.Clone(request)
	sent["prompt"], _ = json.Marshal(h3.Aligned(prompt, start, end, refImages, seconds))
	return sent
}

// clipSeconds is how long the clip Radiance makes for the requested seconds runs: their frames
// rounded up to the next length the card states.
func clipSeconds(card radiance.Model, raw json.RawMessage) (float64, bool) {
	seconds, err := jobrequest.Seconds(raw)
	length := capability.LengthOf(card)
	if err != nil || length == nil {
		return seconds, err == nil
	}
	return length.Made(seconds), true
}

// submitVideo is a video job's submit, which tries again while Radiance is loading or unreachable.
// Radiance answers only once the model is open, so the submit is held for what reason says
// meanwhile and withdrawn once it has been held too long or the load keeps failing.
func submitVideo(ctx context.Context, reporter *queue.Reporter, reason func(context.Context) (string, string), start func(context.Context) (radiance.Video, error)) func() (string, error) {
	return func() (string, error) {
		first := time.Now()
		refusals := 0
		for {
			id, err := reporter.Submit(func(ctx context.Context) (string, error) {
				ctx, stop := context.WithCancelCause(ctx)
				defer stop(nil)
				defer reporter.WatchHold(ctx, stop, reason, false)()
				video, err := start(ctx)
				if held, ok := errors.AsType[fleet.HeldError](context.Cause(ctx)); ok {
					return "", held
				}
				if err == nil && video.ID == "" {
					err = errors.New("Radiance returned no video job ID")
				}
				return video.ID, err
			})
			delay, again := queue.Resend(err, refusals)
			if reporter.Sidestep(err, !again) || !again || time.Since(first) > queue.RefusalLimit {
				return id, err
			}
			if reporter.Yield() {
				return id, err
			}
			if fleet.MemoryWait(err) {
				refusals++
				if err := reporter.Rest(ctx, err, delay); err != nil {
					return "", err
				}
				continue
			}
			if err := reporter.CheckHold(ctx, reason); err != nil {
				reporter.Sidestep(err, false)
				return "", err
			}
			if err := queue.Sleep(ctx, delay); err != nil {
				return "", err
			}
		}
	}
}

// followVideo polls Radiance's video job id, reporting its progress, until it saves the finished
// clip as record describes it.
func followVideo(ctx context.Context, client *radiance.Client, interval time.Duration, id string, submit func() (string, error),
	reporter *queue.Reporter, reason func(context.Context) (string, string), record func(radiance.Video) (items.Media, error)) error {
	for {
		video, err := client.Video(ctx, id)
		// Radiance forgets its video jobs when it restarts, so a lost one is submitted again, once.
		if response, ok := errors.AsType[*radiance.HTTPError](err); ok && response.Status == http.StatusNotFound {
			again, claimErr := reporter.Resubmit()
			if claimErr != nil {
				return claimErr
			}
			if !again {
				return failures.Reason{Text: "The generator lost this video twice — try again", Err: err}
			}
			if id, err = submit(); err != nil {
				return err
			}
			continue
		}
		switch {
		case err != nil && !radiance.Temporary(err):
			return err
		case err == nil:
			switch video.Status {
			case "failed":
				return video.Failure()
			case "completed":
				saved, err := record(video)
				if err != nil {
					return err
				}
				// A download that drops fetches the same video again; once kept, Radiance's copy goes.
				err = reporter.SaveFrom(ctx, saved, func() (io.ReadCloser, error) { return client.VideoContent(ctx, id) })
				if err == nil {
					reporter.Kept(func(ctx context.Context) error { return client.CancelVideo(ctx, id) })
					return nil
				}
				if !radiance.Temporary(err) {
					return err
				}
			case "queued":
				reporter.Waiting()
				if reporter.Yield() {
					return context.Canceled
				}
				if err := reporter.CheckHold(ctx, reason); err != nil {
					reporter.Sidestep(err, false)
					return err
				}
			case "in_progress":
				_ = reporter.Hold("")
				progress := video.Progress
				if video.StepsTotal > 0 {
					progress = 100 * video.StepsDone / video.StepsTotal
				}
				if err := reporter.Progress(progress); err != nil {
					return err
				}
				reporter.Phase(video.Phase)
			default:
				return fmt.Errorf("Radiance returned an unknown video status %q", video.Status)
			}
		}
		if err := queue.Sleep(ctx, interval); err != nil {
			return err
		}
	}
}

func (p videoProvider) Cancel(ctx context.Context, job jobs.Job) error {
	return p.client.CancelVideo(ctx, job.RadianceID)
}
