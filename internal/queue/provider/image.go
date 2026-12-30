package provider

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type imageProvider struct {
	client *radiance.Client
	db     *store.Store
}

func (p imageProvider) Fleet(ctx context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	view, err := p.client.FleetLoad(ctx)
	if err != nil {
		return view, nil, err
	}
	cards, err := fleet.Cards(ctx, p.client)
	return view, cards, err
}

func (p imageProvider) Preload(ctx context.Context, model string) error {
	return p.client.ModelAction(ctx, model, "load")
}

func (p imageProvider) InvalidateFleet() {
	p.client.InvalidateFleet()
}

func (p imageProvider) HoldReason(model string) func(context.Context) (string, string) {
	return fleet.HoldReason(p.client, p.db.Models, model)
}

// Run sends the job's image request, which fails with why Radiance held it once it has waited fleet.HoldLimit.
func (p imageProvider) Run(ctx context.Context, job jobs.Job, reporter *queue.Reporter) error {
	request, err := jobrequest.RadianceParams(job)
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
	delete(request, "response_format")
	cards, err := fleet.Cards(ctx, p.client)
	if err != nil {
		return err
	}
	var model string
	_ = json.Unmarshal(request["model"], &model)
	if _, ok := request["partial_images"]; !ok {
		request["partial_images"] = json.RawMessage(strconv.Itoa(defaultPartialImages(job, request, cards[model])))
	}
	n := 1
	previews := 3
	_ = json.Unmarshal(request["n"], &n)
	_ = json.Unmarshal(request["partial_images"], &previews)
	n = max(1, n)
	previews = max(0, previews)
	limit := batchLimit(cards, model)
	var saved int
	reporter.Submitted()
	ctx = radiance.WithLoading(ctx, func(loading string) {
		reporter.Loading(loading)
		reporter.Loads("Loading " + radiance.NameOfCard(ctx, p.db.Models, loading, cards[loading]))
	})
	if previews == 0 {
		ctx = radiance.WithStarted(ctx, func() { _ = reporter.Started() })
	}
	reason := fleet.HoldReason(p.client, p.db.Models, model)
	first := time.Now()
	refusals := 0
	for _, size := range batches(n, limit) {
		chunk := maps.Clone(request)
		// A result records the LoRAs its job named, not the model's own.
		keepDefaultLoRAs(chunk, cards[model])
		nameNegative(chunk, cards[model])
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
			attempt, stop := context.WithCancelCause(ctx)
			watched := reporter.WatchHold(attempt, stop, reason, previews > 0)
			err = p.client.Images(attempt, endpoint, body, func(image radiance.Image) error {
				mime := "image/" + image.Format
				if strings.HasSuffix(image.Type, ".partial_image") {
					data, err := base64.StdEncoding.DecodeString(image.Base64)
					if err != nil {
						return err
					}
					reporter.Partial(saved+image.Index, image.Step, queue.Preview{MIME: mime, Data: data})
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
			watched()
			if held, ok := errors.AsType[fleet.HeldError](context.Cause(attempt)); ok {
				err = held
			}
			stop(nil)
			// A request Radiance couldn't take yet goes again, unless some images were already saved or
			// Radiance has refused it for queue.RefusalLimit; Dream's first goes back to wait instead.
			delay, again := queue.Resend(err, refusals)
			if saved == 0 && completed == 0 && reporter.Sidestep(err, !again) {
				return err
			}
			if !again || completed > 0 || time.Since(first) > queue.RefusalLimit {
				break
			}
			if saved == 0 {
				if reporter.Yield() {
					return err
				}
			}
			if fleet.MemoryWait(err) {
				refusals++
				if err := reporter.Rest(ctx, err, delay); err != nil {
					return err
				}
				continue
			}
			if err := queue.Sleep(ctx, delay); err != nil {
				return err
			}
		}
		saved += completed
		if err == nil && completed != size {
			return failures.Reason{Text: fmt.Sprintf("The generator stopped after %d of %d images", saved, n)}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// defaultPartialImages picks how many intermediate VAE previews an image job asks Radiance for.
// Background Dream jobs and fast turbo/Chat batches skip extra intermediate decodes to cut latency.
func defaultPartialImages(job jobs.Job, request map[string]json.RawMessage, card radiance.Model) int {
	if job.Background() {
		return 0
	}
	var steps int
	_ = json.Unmarshal(request["num_inference_steps"], &steps)
	if steps <= 0 {
		steps = cmp.Or(card.Capabilities.ImageFixedSteps, int(capability.RequestDefault(card, "num_inference_steps")), card.Capabilities.ImageDefaultSteps)
	}
	switch {
	case job.Origin == "chat" && steps > 0 && steps <= 10:
		return 0
	case job.Origin == "chat":
		return 1
	case steps > 0 && steps <= 4:
		return 0
	case steps > 0 && steps <= 10:
		return 1
	default:
		return 3
	}
}

// nameNegative gives an image request an empty negative prompt where Radiance would refuse it for
// want of one: its guidance is past the scale that turns guidance off, on a model that isn't guided
// by default and so has no negative prompt of its own. A model guided by default keeps its own.
func nameNegative(request map[string]json.RawMessage, card radiance.Model) {
	if _, named := request["negative_prompt"]; named {
		return
	}
	if own := card.Capabilities.ImageNegative; own != nil && *own {
		return
	}
	raw, ok := request["guidance_scale"]
	if !ok {
		raw = request["true_cfg_scale"]
	}
	var guidance float64
	if json.Unmarshal(raw, &guidance) == nil && capability.Guided(card, guidance) {
		request["negative_prompt"] = json.RawMessage(`""`)
	}
}

// keepDefaultLoRAs adds the LoRAs a model's card fills in by default, such as a 4-step variant's
// Lightning adapter, to a request naming its own, since Radiance's default yields to a request's.
// They go in as the "name:strength" text Studio sends its own in.
func keepDefaultLoRAs(request map[string]json.RawMessage, card radiance.Model) {
	var own []json.RawMessage
	if json.Unmarshal(request["loras"], &own) != nil || len(own) == 0 {
		return
	}
	sent, _ := json.Marshal(map[string]json.RawMessage{"loras": request["loras"]})
	named := provenance.SettingsOf(sent, nil, nil).LoRAs
	var loras []json.RawMessage
	for _, d := range card.DefaultLoRAs() {
		if !slices.ContainsFunc(named, func(l provenance.LoRA) bool { return l.Name == d.Name }) {
			text, _ := json.Marshal(d.Name + ":" + strconv.FormatFloat(d.Weight, 'g', -1, 64))
			loras = append(loras, text)
		}
	}
	request["loras"], _ = json.Marshal(append(loras, own...))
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

func (imageProvider) Cancel(context.Context, jobs.Job) error { return nil }

func (imageProvider) StartsOnEvent() {}
