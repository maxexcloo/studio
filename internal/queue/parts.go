package queue

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// ClipPart is one part of a clip longer than its model makes in one go: Studio makes the parts in
// turn, each from the last frame of the one before, and joins them as one video.
type ClipPart struct {
	Prompt  string  `json:"prompt"`
	Seconds float64 `json:"seconds"`
}

// partsField is where a running job's request holds its parts, whose prompts an expand hook writes.
// It never reaches Radiance.
const partsField = "parts"

// ClipParts are the parts of a job's request as it runs, none for a clip made in one go.
func ClipParts(params map[string]json.RawMessage) []ClipPart {
	var parts []ClipPart
	_ = json.Unmarshal(params[partsField], &parts)
	return parts
}

func SetClipParts(params map[string]json.RawMessage, parts []ClipPart) {
	params[partsField], _ = json.Marshal(parts)
}

var errUnwrittenParts = Reason{Text: "Studio couldn't write what happens in each part of this clip — try again, or choose a shorter length"}

// hasSong reports a job set to a song, which Radiance plays through a long clip itself.
func hasSong(job store.Job) bool {
	return slices.ContainsFunc(job.References, func(ref store.Reference) bool { return ref.Role == "song" })
}

// splitClip gives the request of a clip longer than its model makes in one go its parts, with
// those written before a restart. Radiance would make it in one request, but from one prompt whose
// events every stretch plays again.
func (q *Queue) splitClip(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	seconds, err := requestSeconds(params["seconds"])
	if job.Route() != "video" || err != nil || hasSong(job) {
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	lengths := partLengths(videoLength(card), seconds)
	if len(lengths) < 2 {
		return nil
	}
	plan, err := q.files.PartsPlan(job.ID)
	if err != nil {
		return err
	}
	if plan != nil {
		params[partsField] = plan
		return nil
	}
	parts := make([]ClipPart, len(lengths))
	for i, length := range lengths {
		parts[i].Seconds = length
	}
	SetClipParts(params, parts)
	return nil
}

// partLengths splits seconds into as few even parts as the model makes, in lengths it makes, each
// after the first repeating a frame; nil for a length it makes in one go.
func partLengths(l *VideoLength, seconds float64) []float64 {
	if l == nil || l.MaxLongFrames == 0 {
		return nil
	}
	frames := int(math.Ceil(seconds*l.FPS - 1e-9))
	if frames <= l.MaxFrames {
		return nil
	}
	longest := l.MinFrames + (l.MaxFrames-l.MinFrames)/l.FrameStep*l.FrameStep
	left := frames - 1
	n := (left + longest - 2) / (longest - 1)
	lengths := make([]float64, n)
	for i := range lengths {
		part := l.madeFrames((left+n-i-1)/(n-i) + 1)
		lengths[i] = float64(part) / l.FPS
		left = max(left-(part-1), 1)
	}
	return lengths
}

// runParts makes a long clip part by part under one job, going on from the parts an earlier run
// made, then joins them.
func (p videoProvider) runParts(ctx context.Context, job store.Job, request map[string]json.RawMessage, parts []ClipPart,
	reporter *Reporter, reason func(context.Context) (string, string)) error {
	files := reporter.queue.files
	plan, err := json.Marshal(parts)
	if err != nil {
		return err
	}
	keep := func(save func() error) error { return reporter.queue.keep(ctx, reporter.run, save) }
	if err := keep(func() error { return files.SavePartsPlan(job.ID, plan) }); err != nil {
		return err
	}
	made, err := files.Parts(job.ID)
	if err != nil {
		return err
	}
	id := job.RadianceID
	if len(made) > 0 && made[len(made)-1].ID == id {
		id = ""
	}
	noted := false
	for i := len(made); i < len(parts); i++ {
		var part store.Job
		var sent map[string]json.RawMessage
		if err := keep(func() (err error) {
			part, sent, err = p.part(ctx, reporter.queue, job, request, parts, made)
			return err
		}); err != nil {
			return err
		}
		reporter.part, reporter.parts = i, len(parts)
		submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
			return p.start(ctx, part, sent, func(map[string]json.RawMessage) error {
				if noted {
					return nil
				}
				prompt, err := p.partsPrompt(ctx, job, request, parts)
				if err == nil {
					err = reporter.sending(ctx, job, prompt)
				}
				noted = err == nil
				return err
			})
		})
		if id == "" {
			if id, err = submit(); err != nil {
				return err
			}
		}
		if err := followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(radiance.Video) (store.Media, error) {
			return store.Media{}, nil
		}); err != nil {
			return err
		}
		id = ""
		if made, err = files.Parts(job.ID); err != nil {
			return err
		}
	}
	reporter.parts = 0
	record, err := result(job, request, "video", "video/mp4", "", 0, nil, "")
	if err != nil {
		return err
	}
	// The parts stay on disk, so a join that Studio's storage fails is made again from them.
	return keep(func() error {
		input, err := files.JoinParts(ctx, made, media.Input{Record: record})
		if errors.Is(err, media.ErrParts) {
			return Permanent{err}
		} else if err != nil {
			return err
		}
		return reporter.stage(ctx, input)
	})
}

// partsPrompt is the prompts a long clip's parts are sent with (alignFrames), in turn, those an
// earlier run made included.
func (p videoProvider) partsPrompt(ctx context.Context, job store.Job, request map[string]json.RawMessage, parts []ClipPart) (string, error) {
	aligned := slices.Clone(parts)
	for i, part := range parts {
		one, sent := job, maps.Clone(request)
		one.References = partReferences(job.References, i, len(parts))
		sent["prompt"], _ = json.Marshal(part.Prompt)
		sent["seconds"], _ = json.Marshal(part.Seconds)
		sent, err := p.alignFrames(ctx, one, sent)
		if err != nil {
			return "", err
		}
		_ = json.Unmarshal(sent["prompt"], &aligned[i].Prompt)
	}
	all := map[string]json.RawMessage{}
	SetClipParts(all, aligned)
	prompt, _ := words(all)
	return prompt, nil
}

// partReferences are the references part i of n goes with: only the last ends as the clip does, and
// each after the first starts from the frame before it alone.
func partReferences(refs []store.Reference, i, n int) []store.Reference {
	refs = slices.Clone(refs)
	if i < n-1 {
		refs = slices.DeleteFunc(refs, func(ref store.Reference) bool { return ref.Role == "end" })
	}
	if i > 0 {
		refs = slices.DeleteFunc(refs, func(ref store.Reference) bool { return ref.Role != "end" })
		refs = append(refs, store.Reference{Role: "start"})
	}
	return refs
}

// part is the job and request of the part after those made: the first starts as the clip does, and
// each later one only from the last frame before it. The last ends as the clip does.
func (p videoProvider) part(ctx context.Context, q *Queue, job store.Job, request map[string]json.RawMessage, parts []ClipPart, made []media.Part) (store.Job, map[string]json.RawMessage, error) {
	i := len(made)
	sent := maps.Clone(request)
	sent["prompt"], _ = json.Marshal(parts[i].Prompt)
	sent["seconds"], _ = json.Marshal(parts[i].Seconds)
	if i < len(parts)-1 {
		delete(sent, "last_frame")
	}
	if i > 0 {
		var seed int64
		if json.Unmarshal(sent["seed"], &seed) == nil {
			sent["seed"], _ = json.Marshal(seed + int64(i))
		}
		maps.DeleteFunc(sent, func(key string, _ json.RawMessage) bool {
			return key == "first_frame" || key == "input_reference" || key == "task" || strings.HasPrefix(key, "ref_")
		})
		picture, err := q.files.EndPicture(ctx, made[i-1])
		if err != nil {
			return job, nil, err
		}
		card, _, err := q.knownCard(ctx, job.Model)
		if err != nil {
			return job, nil, err
		}
		url := "data:image/png;base64," + base64.StdEncoding.EncodeToString(picture)
		if videoInputsOf(card).keyframes {
			sent["first_frame"], _ = json.Marshal(url)
		} else {
			sent["input_reference"], _ = json.Marshal(map[string]string{"image_url": url})
		}
	}
	job.References = partReferences(job.References, i, len(parts))
	return job, sent, nil
}

// dropParts removes what a run kept of its parts once its job has settled.
func (q *Queue) dropParts(active *run) {
	active.mu.Lock()
	job := active.job
	active.mu.Unlock()
	if job.Route() != "video" || job.Status != "done" && job.Status != "failed" && job.Status != "cancelled" {
		return
	}
	if err := q.files.DropParts(job.ID); err != nil {
		slog.Warn("remove a settled job's parts", "job", job.ID, "error", err)
	}
}
