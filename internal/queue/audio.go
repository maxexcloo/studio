package queue

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue/failures"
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

// fitSpoken fills in what each of an audio job's references says, as Radiance needs a transcript with
// each clip: the one given, else the words the clip was made from.
func (q *Queue) fitSpoken(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) error {
	if job.Kind != "audio" {
		return nil
	}
	if len(job.References) == 0 {
		delete(params, "references")
		return nil
	}
	given := store.SpokenOf(params)
	spoken := make([]store.Spoken, len(job.References))
	for i, ref := range job.References {
		if i < len(given) {
			spoken[i].Text = strings.TrimSpace(given[i].Text)
		}
		if spoken[i].Text != "" {
			continue
		}
		item, err := q.db.Media(ctx, account, ref.ID)
		if err != nil {
			return err
		}
		if spoken[i].Text = strings.TrimSpace(item.Prompt); spoken[i].Text == "" {
			return fmt.Errorf("%w: write what audio reference %d says, word for word", failures.ErrInvalidJob, i+1)
		}
	}
	var err error
	params["references"], err = json.Marshal(spoken)
	return err
}

// withSpoken adds an audio job's clips to its request, each beside its transcript. Radiance reads
// any format, so each goes as it is.
func (q *Queue) withSpoken(ctx context.Context, job store.Job, params map[string]json.RawMessage) error {
	spoken := store.SpokenOf(params)
	if len(spoken) != len(job.References) {
		return failures.ErrReference
	}
	for i, ref := range job.References {
		item, ok := q.reference(ctx, job.AccountID, job.Kind, ref)
		if !ok {
			return q.lost(ctx, job.AccountID, job, ref)
		}
		data, _, err := q.files.Clip(ctx, item)
		if err != nil {
			return failures.Reason{Text: fmt.Sprintf("Studio could not read reference %d", i+1), Err: err}
		}
		spoken[i].Audio = "data:" + item.MIME + ";base64," + base64.StdEncoding.EncodeToString(data)
	}
	var err error
	params["references"], err = json.Marshal(spoken)
	return err
}

// Run sends the request whole and saves the audio Radiance returns.
func (p *Audio) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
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

func (*Audio) Cancel(context.Context, store.Job) error { return nil }
