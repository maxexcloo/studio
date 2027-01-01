package benchmark

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// mediaBenchVersion changes with the prompts or criteria, as results compare only within one.
const mediaBenchVersion = "1"

// mediaBenchSeed makes a model's outputs, and so its scores, repeatable.
var mediaBenchSeed = json.RawMessage("42")

// warmUpPrompt is what the warm-up asks every model for.
const warmUpPrompt = "A red apple on a wooden table, soft daylight"

// videoPoll is how often a run asks Radiance how its video is going.
var videoPoll = 2 * time.Second

// A quick run makes the first prompt alone.
var (
	imagePrompts = []string{
		"A woman in her forties in a yellow raincoat waiting at a tram stop on a rainy evening, city lights reflected in the wet street",
		"A bowl of ramen with a halved egg, sliced pork and green onions on a dark wooden counter, steam rising, photographed from above",
		"A golden retriever leaping to catch a blue frisbee in a sunny park, grass kicked up behind it",
		"A small shop with a hand-painted sign that reads \"OPEN LATE\", a red bicycle leaning to the left of its green door",
		"A lighthouse on a rocky coast at dawn, waves breaking below it and three gulls in the sky",
	}
	videoPrompts = []string{
		"A gray-haired man in an apron kneads bread dough on a floured counter in morning light, the camera slowly pushing in",
		"A golden retriever runs along a beach toward the camera, water splashing under its paws",
		"A folded paper boat drifts down a rain-filled street gutter, the camera following beside it",
	}
)

// criterion is what the vision model scores out of 10, by its label and its key in the reply.
type criterion struct{ label, key, means string }

var (
	imageCriteria = []criterion{
		{"Composition", "composition", "framing, balance and a clear subject"},
		{"Detail", "detail", "sharp, clean detail without noise, smears or artifacts"},
		{"Prompt Match", "prompt_match", "everything the prompt asks for is there, as described, and nothing contradicts it"},
		{"Realism", "realism", "believable anatomy, objects, light and physics"},
	}
	videoCriteria = append([]criterion{
		{"Consistency", "consistency", "the subject and scene stay the same from frame to frame while the action moves on"},
	}, imageCriteria...)
)

// benchRun is one timed output in a result's details.
type benchRun struct {
	Prompt  string             `json:"prompt"`
	Seconds float64            `json:"seconds"`
	Size    string             `json:"size,omitempty"`
	Length  float64            `json:"length,omitempty"`
	Scores  map[string]float64 `json:"scores,omitempty"`
}

// mediaBench measures an image or video model at its card's defaults: a warm-up that isn't counted
// loads it, a fixed prompt set times it and the vision model, where one is set, scores what it
// made. Only the figures are stored.
func (r *Runner) mediaBench(ctx context.Context, run Run) error {
	model, fleet, unpin := r.hold(ctx, run.Model)
	// The vision model may need the memory, so the pin goes before it scores.
	release := sync.OnceFunc(unpin)
	defer release()
	prompts, criteria := imagePrompts, imageCriteria
	if model.Capabilities.Video {
		prompts, criteria = videoPrompts, videoCriteria
	}
	if run.Quick {
		prompts = prompts[:1]
	}
	if _, err := r.make(ctx, model, run.Model, warmUpPrompt, mediaBenchSeed); err != nil {
		return err
	}
	fleet = r.measured(ctx, fleet)
	var runs []benchRun
	var outputs []output
	var seconds, perSecond []float64
	for _, prompt := range prompts {
		made, err := r.make(ctx, model, run.Model, prompt, mediaBenchSeed)
		if err != nil {
			return err
		}
		runs = append(runs, benchRun{Prompt: prompt, Seconds: made.took, Size: made.size, Length: made.length})
		outputs = append(outputs, made)
		seconds = append(seconds, made.took)
		if made.length > 0 {
			perSecond = append(perSecond, made.took/made.length)
		}
	}
	release()
	result := statistics.BenchmarkDetails{Benchmark: statistics.Benchmark{Suite: statistics.SuiteMediaBench, Model: run.Model, Provider: provenance.ProviderRadiance,
		Version: mediaBenchVersion, Setup: setup(outputs[0].size, fleet.TP),
		Metrics: statistics.BenchmarkMetrics{Seconds: statistics.Mean(seconds), PerSecond: statistics.Mean(perSecond)}}}
	if fleet.LoadSeconds > 0 {
		result.Metrics.LoadSeconds = &fleet.LoadSeconds
	}
	if fleet.Charge > 0 {
		gib := float64(fleet.Charge) / (1 << 30)
		result.Metrics.VRAMGiB = &gib
	}
	vision := ""
	if r.Vision != nil {
		vision = r.Vision()
	}
	if vision != "" {
		if err := r.score(ctx, vision, model.Capabilities.Video, runs, outputs, criteria); err != nil {
			// The speeds stand without a score.
			slog.Warn("benchmark score", "model", run.Model, "vision", vision, "error", err)
		} else {
			result.Score, result.Tasks = averages(runs, criteria)
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var err error
	if result.Details, err = json.Marshal(map[string]any{"vision": vision, "runs": runs}); err != nil {
		return err
	}
	_, err = r.db.Statistics.AddBenchmark(ctx, result)
	return err
}

// output is an image or video Radiance made: its size such as "1024x1024", a video's length and the
// time it took, both in seconds.
type output struct {
	data   []byte
	size   string
	length float64
	took   float64
}

// make asks the model for one image or video of prompt at its card's defaults, from seed.
func (r *Runner) make(ctx context.Context, model radiance.Model, id, prompt string, seed json.RawMessage) (output, error) {
	request := map[string]json.RawMessage{"seed": seed}
	request["model"], _ = json.Marshal(id)
	request["prompt"], _ = json.Marshal(prompt)
	start := time.Now()
	ask := r.image
	if model.Capabilities.Video {
		ask = r.video
	}
	made, err := ask(ctx, request)
	made.took = time.Since(start).Seconds()
	return made, err
}

func (r *Runner) image(ctx context.Context, request map[string]json.RawMessage) (output, error) {
	request["n"], request["stream"], request["partial_images"] = json.RawMessage("1"), json.RawMessage("true"), json.RawMessage("0")
	body, err := json.Marshal(request)
	if err != nil {
		return output{}, err
	}
	var made output
	err = r.radiance.Images(ctx, "generations", body, func(image radiance.Image) (err error) {
		made.size = image.Size
		made.data, err = base64.StdEncoding.DecodeString(image.Base64)
		return err
	})
	if err == nil && len(made.data) == 0 {
		err = errors.New("Radiance answered without an image")
	}
	return made, err
}

func (r *Runner) video(ctx context.Context, request map[string]json.RawMessage) (output, error) {
	video, err := r.radiance.StartVideo(ctx, request)
	if err != nil {
		return output{}, err
	}
	// Radiance's copy goes whether the run ends, fails or is stopped.
	defer func() {
		if err := r.radiance.CancelVideo(context.WithoutCancel(ctx), video.ID); err != nil {
			slog.Info("benchmark video", "video", video.ID, "error", err)
		}
	}()
	for {
		switch video.Status {
		case "completed":
			body, err := r.radiance.VideoContent(ctx, video.ID)
			if err != nil {
				return output{}, err
			}
			defer body.Close()
			made := output{size: video.Size}
			made.length, _ = strconv.ParseFloat(video.Seconds, 64)
			made.data, err = io.ReadAll(body)
			return made, err
		case "failed":
			return output{}, fmt.Errorf("Radiance video failed: %s", video.Error.Message)
		case "cancelled", "canceled":
			return output{}, errors.New("Radiance video was cancelled")
		}
		select {
		case <-ctx.Done():
			return output{}, ctx.Err()
		case <-time.After(videoPoll):
		}
		if video, err = r.radiance.Video(ctx, video.ID); err != nil {
			return output{}, err
		}
	}
}

// measured is what Radiance says of a model once it has run, else what it said before.
func (r *Runner) measured(ctx context.Context, before radiance.FleetModel) radiance.FleetModel {
	if fleet, err := r.radiance.FleetLoad(ctx); err == nil {
		if i := slices.IndexFunc(fleet.Models, func(m radiance.FleetModel) bool { return before.ID != "" && m.ID == before.ID }); i >= 0 {
			return fleet.Models[i]
		}
	}
	return before
}

// setup says what a result was measured at, such as "1024×1024 · 2 Cards".
func setup(size string, cards int) string {
	var parts []string
	if size != "" {
		parts = append(parts, strings.Replace(size, "x", "×", 1))
	}
	if cards > 1 {
		parts = append(parts, fmt.Sprintf("%d Cards", cards))
	}
	return strings.Join(parts, " · ")
}

// score has the vision model score each output into its run.
func (r *Runner) score(ctx context.Context, vision string, video bool, runs []benchRun, outputs []output, criteria []criterion) error {
	card, err := r.radiance.Card(ctx, vision)
	if err != nil {
		return err
	}
	asked := make([]seeing.Criterion, len(criteria))
	for i, c := range criteria {
		asked[i] = seeing.Criterion{Key: c.key, Means: c.means}
	}
	for i, made := range outputs {
		images, err := stills(ctx, video, made)
		if err != nil {
			return err
		}
		scores, err := seeing.Eye{Server: r.radiance, Model: vision}.Score(ctx, card, runs[i].Prompt, video, images, asked)
		if err != nil {
			return err
		}
		runs[i].Scores = scores
	}
	return nil
}

// averages is each criterion's mean over the runs by its label, and the mean of those.
func averages(runs []benchRun, criteria []criterion) (*float64, map[string]float64) {
	tasks := map[string]float64{}
	var all []float64
	for _, c := range criteria {
		var scores []float64
		for _, run := range runs {
			scores = append(scores, run.Scores[c.key])
		}
		tasks[c.label] = *statistics.Mean(scores)
		all = append(all, tasks[c.label])
	}
	return statistics.Mean(all), tasks
}

// stills are an output as a vision model reads it: an image, or three frames spread over a clip, at
// most 1024 pixels on a side.
func stills(ctx context.Context, video bool, made output) ([]string, error) {
	dir, err := os.MkdirTemp("", "studio-benchmark-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	source := filepath.Join(dir, "output")
	if err := os.WriteFile(source, made.data, 0o600); err != nil {
		return nil, err
	}
	filter, frames := "scale=w='min(1024,iw)':h='min(1024,ih)':force_original_aspect_ratio=decrease", "1"
	if video {
		frames = "3"
		if made.length > 0 {
			filter = fmt.Sprintf("fps=%f,", 3/made.length) + filter
		}
	}
	if out, err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", source, "-map", "0:v:0", "-an",
		"-vf", filter, "-frames:v", frames, "-c:v", "libwebp", "-f", "image2", filepath.Join(dir, "%d.webp")).CombinedOutput(); err != nil {
		return nil, fmt.Errorf("ffmpeg: %w: %s", err, tail(string(out)))
	}
	paths, err := filepath.Glob(filepath.Join(dir, "*.webp"))
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return nil, errors.New("ffmpeg extracted no frames")
	}
	var images []string
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		images = append(images, "data:image/webp;base64,"+base64.StdEncoding.EncodeToString(data))
	}
	return images, nil
}
