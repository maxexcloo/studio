package queue

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type imageProvider struct{ client *radiance.Client }

type videoProvider struct {
	client   *radiance.Client
	interval time.Duration
}

func RadianceProviders(client *radiance.Client, videoInterval time.Duration) map[string]Provider {
	return map[string]Provider{
		"image": imageProvider{client},
		"video": videoProvider{client, videoInterval},
	}
}

// backlogMember names a pool's backlog member, as its fleet metadata sets it, in the request while
// more of the pool's work waits behind this job, nothing else of Studio's runs on Radiance and the
// member's card fits the request. Radiance otherwise keeps a backlog on whichever member is
// resident, which may hold one card of two.
func backlogMember(ctx context.Context, cards map[string]radiance.Model, job store.Job, request map[string]json.RawMessage, reporter *Reporter) error {
	backlog, err := reporter.Backlog(ctx)
	if err != nil || !backlog {
		return err
	}
	pool := cards[job.Model]
	member, ok := cards[pool.Metadata.Backlog]
	if !pool.Virtual || !ok || !slices.Contains(pool.Pool, member.ID) || !memberFits(member, request) {
		return nil
	}
	request["model"], err = json.Marshal(member.ID)
	return err
}

// cards reads Radiance's model cards by ID.
func cards(ctx context.Context, client *radiance.Client) (map[string]radiance.Model, error) {
	raw, err := client.Models(ctx)
	if err != nil {
		return nil, err
	}
	var catalogue struct{ Data []radiance.Model }
	if err := json.Unmarshal(raw, &catalogue); err != nil {
		return nil, err
	}
	cards := map[string]radiance.Model{}
	for _, card := range catalogue.Data {
		cards[card.ID] = card
	}
	return cards, nil
}

func (p imageProvider) fleet(ctx context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	fleet, err := p.client.FleetLoad(ctx)
	if err != nil {
		return fleet, nil, err
	}
	cards, err := cards(ctx, p.client)
	return fleet, cards, err
}

// holdReason asks Radiance why it holds a request for model it hasn't started: the model, or a
// member of its pool while none is resident, loading, waiting for room or failed to load; empty
// while it only waits its turn.
func holdReason(client *radiance.Client, model string) func(context.Context) string {
	return func(ctx context.Context) string {
		fleet, err := client.FleetLoad(ctx)
		if err != nil {
			return ""
		}
		cards, _ := cards(ctx, client)
		rows := modelRows(fleet, cards, model)
		if slices.ContainsFunc(rows, resident) {
			return ""
		}
		for _, m := range rows {
			switch m.State {
			case "loading":
				return "Loading " + cmp.Or(cards[m.ID].Metadata.Name, m.ID)
			case "waiting":
				return waitingForMemory
			case "failed":
				return cmp.Or(radiance.LoadFailure(m.ErrorCode), "The model failed to load")
			}
		}
		return ""
	}
}

// memberFits reports whether a card's stated limits accept the request, as Radiance's pool routing reads
// a member's card: its pictures, size and adapters.
func memberFits(card radiance.Model, request map[string]json.RawMessage) bool {
	c := card.Capabilities
	var images []json.RawMessage
	_ = json.Unmarshal(request["images"], &images)
	if _, ok := request["image"]; ok {
		images = append(images, request["image"])
	}
	if len(images) > 0 && (c.Image && !c.ImageEdit || c.ImageMaxRefs > 0 && float64(len(images)) > c.ImageMaxRefs) {
		return false
	}
	var size string
	_ = json.Unmarshal(request["size"], &size)
	if width, height := radiance.Size(size); c.ImageMaxPixels > 0 && width*height > c.ImageMaxPixels {
		return false
	}
	return c.LoRAs == nil || *c.LoRAs || !hasAdapter(request["loras"]) && !hasAdapter(request["lora"])
}

// Run sends the job's image request, which fails with why Radiance held it once it has waited holdLimit.
func (p imageProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	err := p.run(ctx, stop, job, reporter)
	if held, ok := errors.AsType[heldError](context.Cause(ctx)); ok {
		return held
	}
	return err
}

func (p imageProvider) run(ctx context.Context, stop context.CancelCauseFunc, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	endpoint := "generations"
	if _, ok := request["images"]; ok {
		endpoint = "edits"
	} else if _, ok := request["image"]; ok {
		endpoint = "edits"
	}
	request["stream"] = json.RawMessage("true")
	if _, ok := request["partial_images"]; !ok {
		request["partial_images"] = json.RawMessage("3")
		// Nobody watches Dream's background jobs run.
		if job.Origin == "dream" {
			request["partial_images"] = json.RawMessage("0")
		}
	}
	delete(request, "response_format")
	cards, err := cards(ctx, p.client)
	if err != nil {
		return err
	}
	if err := backlogMember(ctx, cards, job, request, reporter); err != nil {
		return err
	}
	var model string
	_ = json.Unmarshal(request["model"], &model)
	n := 1
	previews := 3
	_ = json.Unmarshal(request["n"], &n)
	_ = json.Unmarshal(request["partial_images"], &previews)
	limit := batchLimit(cards, model)
	var saved int
	reporter.Submitted()
	ctx = radiance.WithLoading(ctx, func(loading string) {
		reporter.Loading(loading)
		_ = reporter.hold("Loading " + cmp.Or(cards[loading].Metadata.Name, loading))
	})
	defer reporter.watchHold(ctx, stop, holdReason(p.client, model))()
	first := time.Now()
	for _, size := range batches(n, limit) {
		chunk := maps.Clone(request)
		chunk["n"] = json.RawMessage(strconv.Itoa(size))
		var seed int64
		if saved > 0 && json.Unmarshal(request["seed"], &seed) == nil {
			chunk["seed"] = json.RawMessage(strconv.FormatInt(seed+int64(saved), 10))
		}
		body, err := json.Marshal(chunk)
		if err != nil {
			return err
		}
		var completed int
		var seen map[int]bool
		for {
			completed, seen = 0, map[int]bool{}
			err = p.client.Images(ctx, endpoint, body, func(image radiance.Image) error {
				mime := "image/" + image.Format
				if strings.HasSuffix(image.Type, ".partial_image") {
					data, err := base64.StdEncoding.DecodeString(image.Base64)
					if err != nil {
						return err
					}
					reporter.Partial(saved+image.Index, image.Step, Preview{MIME: mime, Data: data})
					// Radiance renders a request's images as one batch, so its preview steps, counted from
					// one, advance them all together.
					return reporter.Progress(100 * ((previews+1)*saved + image.Step*size) / ((previews + 1) * n))
				}
				record, err := result(job, request, "image", mime, image.Size, 0, image.Seed, image.Served)
				if err != nil {
					return err
				}
				if seen[image.Index] {
					return errors.New("Radiance repeated a completed image")
				}
				seen[image.Index] = true
				completed++
				if err := reporter.Save(ctx, media.Input{
					Record: record, Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(image.Base64))),
				}); err != nil {
					return err
				}
				return reporter.Progress(100 * ((previews+1)*saved + previews*size + completed) / ((previews + 1) * n))
			})
			// A request Radiance couldn't take yet goes again, unless some images were already saved or
			// Radiance has refused it for refusalLimit; Dream's first goes back to wait instead.
			delay, again := resend(err)
			if !again || completed > 0 || time.Since(first) > refusalLimit {
				break
			}
			if saved == 0 {
				if yielded, yerr := reporter.Yield(ctx); yerr != nil || yielded {
					return cmp.Or(yerr, err)
				}
			}
			if err := wait(ctx, delay); err != nil {
				return err
			}
		}
		saved += completed
		if err == nil && completed != size {
			return fmt.Errorf("Radiance image stream ended after %d of %d images", saved, n)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// batchLimit is how many images one request to model makes, 0 while its card doesn't say. A pool
// takes the smallest any member's card states, as a pool's card states its routed member's and
// the request may reach another; remove that once Radiance's pool routes by n.
func batchLimit(cards map[string]radiance.Model, model string) int {
	card := cards[model]
	if !card.Virtual {
		return card.Capabilities.ImageMaxBatch
	}
	limit := 0
	for _, member := range card.Pool {
		if batch := cards[member].Capabilities.ImageMaxBatch; batch > 0 && (limit == 0 || batch < limit) {
			limit = batch
		}
	}
	return cmp.Or(limit, card.Capabilities.ImageMaxBatch)
}

// batches splits n images into requests of at most limit each; a limit of 0 means one request.
func batches(n, limit int) []int {
	if limit < 1 || n <= limit {
		return []int{n}
	}
	var sizes []int
	for ; n > 0; n -= limit {
		sizes = append(sizes, min(n, limit))
	}
	return sizes
}

func (imageProvider) Cancel(context.Context, store.Job) error { return nil }

func (imageProvider) startsOnEvent() {}

func (p videoProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	reason := holdReason(p.client, job.Model)
	submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
		sent, err := p.alignFrames(ctx, job, request)
		if err != nil {
			return radiance.Video{}, err
		}
		return p.client.StartVideo(ctx, sent)
	})
	id := job.RadianceID
	if id == "" {
		if id, err = submit(); err != nil {
			return err
		}
	}
	return followVideo(ctx, p.client, p.interval, id, submit, reporter, reason, func(video radiance.Video) (store.Media, error) {
		duration, _ := strconv.ParseFloat(video.Seconds, 64)
		return result(job, request, "video", "video/mp4", video.Size, duration, video.Seed, "")
	})
}

// alignFrames is the request sent for an H3 clip with a start or end picture: its prompt led by
// the line MiniMax's guide gives for those pictures, which H3 reads as <Picture 1> and <Picture 2>
// only then. The job keeps the prompt as written.
func (p videoProvider) alignFrames(ctx context.Context, job store.Job, request map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	var start, end bool
	for _, ref := range job.References {
		start, end = start || ref.Role == "start", end || ref.Role == "end"
	}
	if !start && !end {
		return request, nil
	}
	cards, err := cards(ctx, p.client)
	if err != nil {
		return nil, err
	}
	return frameLine(cards[job.Model], start, end, request), nil
}

func frameLine(card radiance.Model, start, end bool, request map[string]json.RawMessage) map[string]json.RawMessage {
	if card.Metadata.FamilyName != radiance.H3Family {
		return request
	}
	line := radiance.H3FirstFrame
	if end {
		seconds, ok := clipSeconds(card, request["seconds"])
		if !ok {
			return request
		}
		last := fmt.Sprintf("%.2f", seconds)
		line = "How the reference pictures align with the target video \u2014 <Picture 1> (from [Shot 1]) aligns with the " + last + "-second mark of the target video."
		if start {
			line = "How the reference pictures align with the target video \u2014 Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the " + last + "-second mark of the target video."
		}
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	// The motion writer already leads a first-frame prompt with the line.
	prompt = strings.TrimSpace(strings.TrimPrefix(prompt, radiance.H3FirstFrame))
	sent := maps.Clone(request)
	sent["prompt"], _ = json.Marshal(line + "\n\n" + prompt)
	return sent
}

// clipSeconds is how long the clip Radiance makes for the requested seconds runs: their frames
// rounded up to the next length the card states.
func clipSeconds(card radiance.Model, raw json.RawMessage) (float64, bool) {
	seconds, err := requestSeconds(raw)
	length := videoLength(card)
	if err != nil || length == nil {
		return seconds, err == nil
	}
	frames := max(int(math.Ceil(seconds*length.FPS-1e-9)), length.MinFrames)
	if over := (frames - length.MinFrames) % length.FrameStep; over > 0 {
		frames += length.FrameStep - over
	}
	return float64(frames) / length.FPS, true
}

// refusalLimit is how long Studio sends a request again while Radiance refuses it, longer than
// Radiance takes to load a model; past it the job fails with Radiance's last refusal.
const refusalLimit = 15 * time.Minute

// resend reports how long to wait before sending a refused request again: only while Radiance is
// still loading the model or can't be reached. A failed load fails the job at once, as another try
// only evicts the models in use to fail again.
func resend(err error) (time.Duration, bool) {
	if response, ok := errors.AsType[*radiance.HTTPError](err); ok && radiance.LoadFailure(response.Code) != "" {
		return 0, false
	}
	return radiance.Again(err)
}

// submitVideo is a video job's submit, which tries again while Radiance is loading or unreachable.
func submitVideo(ctx context.Context, reporter *Reporter, reason func(context.Context) string, start func(context.Context) (radiance.Video, error)) func() (string, error) {
	return func() (string, error) {
		first := time.Now()
		for {
			id, err := reporter.Submit(func(ctx context.Context) (string, error) {
				video, err := start(ctx)
				if err == nil && video.ID == "" {
					err = errors.New("Radiance returned no video job ID")
				}
				return video.ID, err
			})
			delay, again := resend(err)
			if !again || time.Since(first) > refusalLimit {
				return id, err
			}
			if yielded, yerr := reporter.Yield(ctx); yerr != nil || yielded {
				return id, cmp.Or(yerr, err)
			}
			if err := reporter.checkHold(ctx, reason); err != nil {
				return "", err
			}
			if err := wait(ctx, delay); err != nil {
				return "", err
			}
		}
	}
}

// followVideo polls Radiance's video job id, reporting its progress, until it saves the finished
// clip as record describes it.
func followVideo(ctx context.Context, client *radiance.Client, interval time.Duration, id string, submit func() (string, error),
	reporter *Reporter, reason func(context.Context) string, record func(radiance.Video) (store.Media, error)) error {
	for {
		video, err := client.Video(ctx, id)
		var response *radiance.HTTPError
		switch {
		// Radiance forgets its video jobs when it restarts, so a lost one is submitted again, once.
		case errors.As(err, &response) && response.Status == http.StatusNotFound:
			again, claimErr := reporter.Resubmit()
			if claimErr != nil {
				return claimErr
			}
			if !again {
				return fmt.Errorf("Radiance lost this video again after Studio sent it once more: %w", err)
			}
			if id, err = submit(); err != nil {
				return err
			}
			continue
		case err != nil && !radiance.Temporary(err):
			return err
		case err == nil:
			switch video.Status {
			case "failed":
				return fmt.Errorf("Radiance video failed: %s", video.Error.Message)
			case "completed":
				saved, err := record(video)
				if err != nil {
					return err
				}
				// A download that drops fetches the same video again; once saved, Radiance's copy goes.
				body, err := client.VideoContent(ctx, id)
				if err == nil {
					if err = reporter.Save(ctx, media.Input{Record: saved, Body: body}); err == nil {
						if err := client.CancelVideo(ctx, id); err != nil {
							slog.Warn("delete a saved video from Radiance", "video", id, "error", err)
						}
						return nil
					}
				}
				if !radiance.Temporary(err) {
					return err
				}
			case "queued":
				reporter.Waiting()
				if err := reporter.checkHold(ctx, reason); err != nil {
					return err
				}
			case "in_progress":
				_ = reporter.hold("")
				progress := video.Progress
				if video.StepsTotal > 0 {
					progress = 100 * video.StepsDone / video.StepsTotal
				}
				if err := reporter.Progress(progress); err != nil {
					return err
				}
			default:
				return fmt.Errorf("Radiance returned an unknown video status %q", video.Status)
			}
		}
		if err := wait(ctx, interval); err != nil {
			return err
		}
	}
}

func (p videoProvider) Cancel(ctx context.Context, job store.Job) error {
	return p.client.CancelVideo(ctx, job.RadianceID)
}

func parameters(job store.Job) (map[string]json.RawMessage, error) {
	var request map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &request); err != nil {
		return nil, err
	}
	if request == nil {
		request = make(map[string]json.RawMessage)
	}
	model, err := json.Marshal(job.Model)
	request["model"] = model
	if job.Origin == "dream" {
		// Radiance admits Dream's requests after what people wait for.
		request["priority"] = json.RawMessage("-1")
	}
	return request, err
}

func result(job store.Job, request map[string]json.RawMessage, kind, mime, size string, duration float64, seed *uint64, served string) (store.Media, error) {
	sent, err := json.Marshal(request)
	settings := store.SettingsOf(sent, job.References, job.LoRATriggers)
	if seed != nil {
		settings.Seed = seed
	}
	if served != "" && served != job.Model {
		settings.Served = served
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	width, height := radiance.Size(size)
	return store.Media{
		AccountID: job.AccountID, Kind: kind, MIME: mime, Width: width, Height: height,
		Duration: duration, Prompt: prompt, Model: job.Model, Settings: settings, Fallback: job.Fallback,
		ParentID: job.ParentID,
	}, err
}
