package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Audio makes speech or music on Radiance's /v1/audio/speech, one request a clip.
type Audio struct{ client *radiance.Client }

func NewAudio(client *radiance.Client) *Audio { return &Audio{client} }

// check reads an audio request against its model's card: text, the instructions it requires, a
// length it can make and a voice only where it names one. The catalogue keeps the capabilities
// Radiance last listed, as a cold model's card states none after Radiance restarts.
func (p *Audio) check(ctx context.Context, db *store.Store, a store.Account, job store.Job, params map[string]json.RawMessage) error {
	models, err := p.client.Catalogue(ctx, db, a)
	if err != nil {
		return err
	}
	var c radiance.AudioCapabilities
	if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model }); i >= 0 {
		c = models[i].Capabilities.AudioCapabilities
	}
	if !c.Audio || c.AudioKind == "" {
		return FieldError{"model", fmt.Errorf("%w: choose a model that makes audio", ErrInvalidJob)}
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
		return FieldError{"request.prompt", fmt.Errorf("%w: write the lyrics", ErrInvalidJob)}
	case text("prompt") == "":
		return FieldError{"request.prompt", fmt.Errorf("%w: write the text to speak", ErrInvalidJob)}
	case c.AudioInstructionsRequired && text("instructions") == "":
		return FieldError{"request.instructions", fmt.Errorf("%w: this model needs instructions", ErrInvalidJob)}
	case text("instructions") != "" && !c.AudioInstructions:
		return FieldError{"request.instructions", fmt.Errorf("%w: this model takes no instructions", ErrInvalidJob)}
	case text("voice") != "" && !c.AudioVoice && !c.AudioVoiceLibrary:
		return FieldError{"request.voice", fmt.Errorf("%w: this model takes no voice", ErrInvalidJob)}
	case duration != nil && (*duration <= 0 || c.AudioMaxSeconds > 0 && *duration > c.AudioMaxSeconds):
		return FieldError{"request.seconds", fmt.Errorf("%w: this model makes up to %g seconds", ErrInvalidJob, c.AudioMaxSeconds)}
	}
	return nil
}

// Run sends the request whole and saves the audio Radiance returns.
func (p *Audio) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	sent := map[string]json.RawMessage{"model": request["model"], "input": request["prompt"], "response_format": json.RawMessage(`"wav"`)}
	for _, key := range []string{"instructions", "voice", "duration", "seed"} {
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

func (*Audio) Cancel(context.Context, store.Job) error { return nil }
