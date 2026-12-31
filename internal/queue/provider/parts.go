package provider

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// runParts makes a long clip part by part under one job, going on from the parts an earlier run
// made, then joins them.
func (p videoProvider) runParts(ctx context.Context, job jobs.Job, request map[string]json.RawMessage, parts []jobrequest.ClipPart,
	reporter *queue.Reporter, reason func(context.Context) (string, string)) error {
	plan, err := json.Marshal(parts)
	if err != nil {
		return err
	}
	if err := reporter.Keep(ctx, func() error { return p.files.SavePartsPlan(job.ID, plan) }); err != nil {
		return err
	}
	made, err := p.files.Parts(job.ID)
	if err != nil {
		return err
	}
	id := job.RadianceID
	if len(made) > 0 && made[len(made)-1].ID == id {
		id = ""
	}
	noted := false
	for i := len(made); i < len(parts); i++ {
		var part jobs.Job
		var sent map[string]json.RawMessage
		if err := reporter.Keep(ctx, func() (err error) {
			part, sent, err = p.part(ctx, job, request, parts, made)
			return err
		}); err != nil {
			return err
		}
		reporter.Part(i, len(parts))
		submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
			return p.start(ctx, part, sent, func(map[string]json.RawMessage) error {
				if noted {
					return nil
				}
				prompt, err := p.partsPrompt(ctx, job, request, parts)
				if err == nil {
					err = reporter.Sending(ctx, job, prompt)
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
		if err := followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(radiance.Video) (items.Media, error) {
			return items.Media{}, nil
		}); err != nil {
			return err
		}
		id = ""
		if made, err = p.files.Parts(job.ID); err != nil {
			return err
		}
	}
	reporter.Part(0, 0)
	record, err := result(job, request, "video", "video/mp4", "", 0, nil, "")
	if err != nil {
		return err
	}
	// The parts stay on disk, so a join that Studio's storage fails is made again from them.
	return reporter.Keep(ctx, func() error {
		input, err := p.files.JoinParts(ctx, made, media.Input{Record: record})
		if errors.Is(err, media.ErrParts) {
			return failures.Permanent{Err: err}
		} else if err != nil {
			return err
		}
		return reporter.Stage(ctx, input)
	})
}

// partsPrompt is the prompts a long clip's parts are sent with (alignFrames), in turn, those an
// earlier run made included.
func (p videoProvider) partsPrompt(ctx context.Context, job jobs.Job, request map[string]json.RawMessage, parts []jobrequest.ClipPart) (string, error) {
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
	jobrequest.SetClipParts(all, aligned)
	prompt, _ := prompthistory.Words(all)
	return prompt, nil
}

// partReferences are the references part i of n goes with: only the last ends as the clip does, and
// each after the first starts from the frame before it alone.
func partReferences(refs []provenance.Reference, i, n int) []provenance.Reference {
	refs = slices.Clone(refs)
	if i < n-1 {
		refs = slices.DeleteFunc(refs, func(ref provenance.Reference) bool { return ref.Role == "end" })
	}
	if i > 0 {
		refs = slices.DeleteFunc(refs, func(ref provenance.Reference) bool { return ref.Role != "end" })
		refs = append(refs, provenance.Reference{Role: "start"})
	}
	return refs
}

// part is the job and request of the part after those made: the first starts as the clip does, and
// each later one only from the last frame before it. The last ends as the clip does.
func (p videoProvider) part(ctx context.Context, job jobs.Job, request map[string]json.RawMessage, parts []jobrequest.ClipPart, made []media.Part) (jobs.Job, map[string]json.RawMessage, error) {
	i := len(made)
	sent := maps.Clone(request)
	sent["prompt"], _ = json.Marshal(parts[i].Prompt)
	sent["seconds"], _ = json.Marshal(parts[i].Seconds)
	if i < len(parts)-1 {
		delete(sent, "last_frame")
	}
	if i > 0 {
		var seed uint64
		if json.Unmarshal(sent["seed"], &seed) == nil {
			sent["seed"], _ = json.Marshal(seed + uint64(i))
		}
		maps.DeleteFunc(sent, func(key string, _ json.RawMessage) bool {
			return key == "first_frame" || key == "input_reference" || key == "task" || strings.HasPrefix(key, "ref_")
		})
		picture, err := p.files.EndPicture(ctx, made[i-1])
		if err != nil {
			return job, nil, err
		}
		card, _, err := jobrequest.KnownCard(ctx, p.db, job.Model)
		if err != nil {
			return job, nil, err
		}
		url := "data:image/png;base64," + base64.StdEncoding.EncodeToString(picture)
		if capability.VideoInputsOf(card).Keyframes {
			sent["first_frame"], _ = json.Marshal(url)
		} else {
			sent["input_reference"], _ = json.Marshal(map[string]string{"image_url": url})
		}
	}
	job.References = partReferences(job.References, i, len(parts))
	return job, sent, nil
}
