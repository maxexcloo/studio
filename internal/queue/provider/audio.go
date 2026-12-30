package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// audioProvider makes speech or music on Radiance's /v1/audio/speech, one request a clip.
type audioProvider struct {
	client *radiance.Client
	db     *store.Store
}

// Check reads an audio request against its model's card: text, the instructions it requires, a
// length it can make and a voice only where it names one. The catalogue keeps the capabilities
// Radiance last listed, as a cold model's card states none after Radiance restarts.
func (p *audioProvider) Check(ctx context.Context, a accounts.Account, job jobs.Job, params map[string]json.RawMessage) error {
	models, err := p.client.Catalogue(ctx, p.db.Models, a)
	if err != nil {
		return err
	}
	var c radiance.AudioCapabilities
	if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model }); i >= 0 {
		c = models[i].Capabilities.AudioCapabilities
	}
	if !c.Audio || c.AudioKind == "" {
		return failures.FieldError{Field: "model", Err: fmt.Errorf("%w: choose a model that makes audio", failures.ErrInvalidJob)}
	}
	text := func(key string) string {
		var s string
		_ = json.Unmarshal(params[key], &s)
		return strings.TrimSpace(s)
	}
	var duration *float64
	_ = json.Unmarshal(params["duration"], &duration)
	switch {
	case text("prompt") == "" && c.AudioKind == "music":
		return failures.FieldError{Field: "request.prompt", Err: fmt.Errorf("%w: write the lyrics", failures.ErrInvalidJob)}
	case text("prompt") == "":
		return failures.FieldError{Field: "request.prompt", Err: fmt.Errorf("%w: write the text to speak", failures.ErrInvalidJob)}
	case c.AudioInstructionsRequired && text("instructions") == "":
		return failures.FieldError{Field: "request.instructions", Err: fmt.Errorf("%w: this model needs instructions", failures.ErrInvalidJob)}
	case text("instructions") != "" && !c.AudioInstructions:
		return failures.FieldError{Field: "request.instructions", Err: fmt.Errorf("%w: this model takes no instructions", failures.ErrInvalidJob)}
	case text("voice") != "" && !c.AudioVoice && !c.AudioVoiceLibrary:
		return failures.FieldError{Field: "request.voice", Err: fmt.Errorf("%w: this model takes no voice", failures.ErrInvalidJob)}
	case duration != nil && (*duration <= 0 || c.AudioMaxSeconds > 0 && *duration > c.AudioMaxSeconds):
		return failures.FieldError{Field: "request.seconds", Err: fmt.Errorf("%w: this model makes up to %g seconds", failures.ErrInvalidJob, c.AudioMaxSeconds)}
	}
	return nil
}

// Run sends the request whole and saves the audio Radiance returns.
func (p *audioProvider) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	request, err := jobrequest.RadianceParams(job)
	if err != nil {
		return err
	}
	sent := map[string]json.RawMessage{"model": request["model"], "input": request["prompt"], "response_format": json.RawMessage(`"wav"`)}
	for _, key := range []string{"instructions", "voice", "references", "duration", "seed"} {
		if value, ok := request[key]; ok {
			sent[key] = value
		}
	}
	reporter.Submitted()
	body, err := p.client.Speech(ctx, sent)
	if err != nil {
		return err
	}
	record, err := result(job, request, "audio", "audio/wav", "", 0, nil, "")
	if err != nil {
		body.Close()
		return err
	}
	return reporter.Save(ctx, media.Input{Record: record, Body: body})
}

func (*audioProvider) Cancel(context.Context, jobs.Job) error { return nil }
