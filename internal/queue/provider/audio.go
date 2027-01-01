package provider

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"unicode"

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

// capabilities are what a model's card says it makes, or none for one that isn't listed. The catalogue keeps
// what Radiance last listed, as a cold model's card states nothing after Radiance restarts.
func (p *audioProvider) capabilities(ctx context.Context, a accounts.Account, model string) (radiance.AudioCapabilities, error) {
	models, err := p.client.Catalogue(ctx, p.db.Models, a)
	if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == model }); i >= 0 {
		return models[i].Capabilities.AudioCapabilities, err
	}
	return radiance.AudioCapabilities{}, err
}

// Check reads an audio request against its model's card: text, the instructions it requires, a
// length it can make and a voice only where it names one.
func (p *audioProvider) Check(ctx context.Context, a accounts.Account, job jobs.Job, params map[string]json.RawMessage) error {
	c, err := p.capabilities(ctx, a, job.Model)
	if err != nil {
		return err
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

// Run sends the request whole and saves the audio Radiance returns. Speech with no length set is sent a ceiling,
// as a speech model at times never stops; one that fills it is made once more without, so slow speech is never
// cut. The ceiling isn't the person's setting, so nothing records it.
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
	ceiling := p.ceiling(ctx, job, request)
	if ceiling > 0 {
		sent["duration"], _ = json.Marshal(ceiling)
	}
	reporter.Submitted()
	body, err := p.client.Speech(ctx, sent)
	if err != nil {
		return err
	}
	if ceiling > 0 {
		clip := bufio.NewReader(body)
		if seconds := wavSeconds(clip); seconds >= ceiling-shortfall {
			body.Close()
			slog.Info("Speech filled its ceiling and is made again without one", "id", job.ID, "model", job.Model, "ceiling", ceiling)
			reporter.Waiting()
			delete(sent, "duration")
			if body, err = p.client.Speech(ctx, sent); err != nil {
				return err
			}
		} else {
			body = struct {
				io.Reader
				io.Closer
			}{clip, body}
		}
	}
	record, err := result(job, request, "audio", "audio/wav", "", 0, nil, "")
	if err != nil {
		body.Close()
		return err
	}
	return reporter.Save(ctx, media.Input{Record: record, Body: body})
}

// shortfall is how many seconds under its ceiling a clip that filled it may run, as models make whole frames.
const shortfall = 0.5

// ceiling is the most seconds to send for speech whose length the person left to the model, or 0 for none: music,
// a length they set, or one the model's own limit already holds.
func (p *audioProvider) ceiling(ctx context.Context, job jobs.Job, request map[string]json.RawMessage) float64 {
	var set *float64
	var text string
	_, _ = json.Unmarshal(request["duration"], &set), json.Unmarshal(request["prompt"], &text)
	if set != nil {
		return 0
	}
	a, err := p.db.Accounts.EnabledAccount(ctx, job.AccountID)
	var c radiance.AudioCapabilities
	if err == nil {
		c, err = p.capabilities(ctx, a, job.Model)
	}
	if err != nil {
		slog.Warn("Studio could not read a speech model's limit, so its speech has no ceiling", "id", job.ID, "model", job.Model, "error", err)
		return 0
	}
	if most := longestSpoken(text); c.AudioKind == "speech" && most < c.AudioMaxSeconds {
		return most
	}
	return 0
}

// longestSpoken is more seconds than text takes to say: ten, and half a second for each letter or digit, several
// times what ordinary speech takes. It counts characters, not words, as some scripts don't part their words.
func longestSpoken(text string) float64 {
	n := 0
	for _, r := range text {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			n++
		}
	}
	return 10 + float64(n)/2
}

// wavSeconds is how long a WAV runs by its header, which it leaves unread, or 0 where that doesn't say.
func wavSeconds(r *bufio.Reader) float64 {
	head, _ := r.Peek(r.Size())
	if len(head) < 12 || string(head[:4]) != "RIFF" || string(head[8:12]) != "WAVE" {
		return 0
	}
	var rate uint32
	for at := 12; at+8 <= len(head); {
		size := binary.LittleEndian.Uint32(head[at+4:])
		switch chunk := string(head[at : at+4]); {
		case chunk == "fmt " && at+20 <= len(head):
			rate = binary.LittleEndian.Uint32(head[at+16:])
		case chunk == "data" && rate > 0 && size != 1<<32-1:
			return float64(size) / float64(rate)
		case chunk == "data":
			return 0
		}
		at += 8 + int(size) + int(size%2)
	}
	return 0
}

func (*audioProvider) Cancel(context.Context, jobs.Job) error { return nil }
