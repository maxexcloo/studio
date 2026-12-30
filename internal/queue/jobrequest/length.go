package jobrequest

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// ClipPart is one part of a clip longer than its model makes in one go: Studio makes the parts in
// turn, each from the last frame of the one before, and joins them as one video.
type ClipPart struct {
	Prompt  string  `json:"prompt"`
	Seconds float64 `json:"seconds"`
}

// PartsField is where a running job's request holds its parts, whose prompts an expand hook writes.
// It never reaches Radiance.
const PartsField = "parts"

// ClipParts are the parts of a job's request as it runs, none for a clip made in one go.
func ClipParts(params map[string]json.RawMessage) []ClipPart {
	var parts []ClipPart
	_ = json.Unmarshal(params[PartsField], &parts)
	return parts
}

func SetClipParts(params map[string]json.RawMessage, parts []ClipPart) {
	params[PartsField], _ = json.Marshal(parts)
}

var ErrUnwrittenParts = failures.Reason{Text: "Studio couldn't write what happens in each part of this clip — try again, or choose a shorter length"}

// hasSong reports a job set to a song, which Radiance plays through a long clip itself.
func hasSong(job jobs.Job) bool {
	return slices.ContainsFunc(job.References, func(ref provenance.Reference) bool { return ref.Role == "song" })
}

// SplitClip gives the request of a clip longer than its model makes in one go its parts, with
// those written before a restart. Radiance would make it in one request, but from one prompt whose
// events every stretch plays again.
func (f Fitter) SplitClip(ctx context.Context, job jobs.Job, params map[string]json.RawMessage) error {
	seconds, err := Seconds(params["seconds"])
	if job.Route() != "video" || err != nil || hasSong(job) {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	lengths := capability.PartLengths(capability.LengthOf(card), seconds)
	if len(lengths) < 2 {
		return nil
	}
	plan, err := f.files.PartsPlan(job.ID)
	if err != nil {
		return err
	}
	if plan != nil {
		params[PartsField] = plan
		return nil
	}
	parts := make([]ClipPart, len(lengths))
	for i, length := range lengths {
		parts[i].Seconds = length
	}
	SetClipParts(params, parts)
	return nil
}

// checkSeconds refuses a video job longer than its model makes, once the model's card states its
// lengths, counting frames as Radiance does. A shorter one gets the model's shortest clip. One longer
// than it makes in one go needs a text model to write its parts, unless it plays to a song.
func (f Fitter) checkSeconds(ctx context.Context, job jobs.Job, params map[string]json.RawMessage) error {
	seconds, err := Seconds(params["seconds"])
	if job.Route() != "video" || err != nil {
		return nil
	}
	card, _, err := KnownCard(ctx, f.db, job.Model)
	if err != nil {
		return err
	}
	length := capability.LengthOf(card)
	if length != nil {
		limit := length.MaxFrames
		if job.InParts || hasSong(job) {
			limit = max(limit, length.MaxLongFrames)
		}
		if math.Ceil(seconds*length.FPS-1e-9) > float64(limit) {
			return fmt.Errorf("%w: this model makes clips up to %.2f seconds", failures.ErrInvalidJob, float64(limit)/length.FPS)
		}
	}
	return nil
}

// Seconds reads a video request's seconds, which may be written as a string.
func Seconds(raw json.RawMessage) (float64, error) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		raw = json.RawMessage(text)
	}
	return strconv.ParseFloat(string(raw), 64)
}
