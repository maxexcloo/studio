package queue

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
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
		"audio": NewAudio(client),
		"video": videoProvider{client, videoInterval},
	}
}

// cards reads Radiance's model cards by ID, each that states no capabilities with those Radiance
// last listed for it.
func cards(ctx context.Context, client *radiance.Client) (map[string]radiance.Model, error) {
	raw, err := client.Models(ctx)
	if err != nil {
		return nil, err
	}
	var catalogue struct{ Data []json.RawMessage }
	if err := json.Unmarshal(raw, &catalogue); err != nil {
		return nil, err
	}
	cards := map[string]radiance.Model{}
	for _, raw := range catalogue.Data {
		card := radiance.Model{Card: raw}
		if err := json.Unmarshal(raw, &card); err != nil {
			return nil, err
		}
		cards[card.ID] = card
	}
	if client.Fits != nil {
		recallCapabilities(ctx, client.Fits, cards)
	}
	return cards, nil
}

// recallCapabilities gives each card that states no capabilities those Radiance last listed for it,
// as the catalogue does (radiance.Model.Recall).
func recallCapabilities(ctx context.Context, db *store.Store, cards map[string]radiance.Model) {
	var known map[string]json.RawMessage
	for id, card := range cards {
		if card.Stated() {
			continue
		}
		if known == nil {
			var err error
			if known, err = db.ModelCapabilities(ctx); err != nil {
				return
			}
		}
		if card.Recall(known[id]) {
			cards[id] = card
		}
	}
}

func (p imageProvider) fleet(ctx context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	fleet, err := p.client.FleetLoad(ctx)
	if err != nil {
		return fleet, nil, err
	}
	cards, err := cards(ctx, p.client)
	return fleet, cards, err
}

func (p imageProvider) preload(ctx context.Context, model string) error {
	return p.client.ModelAction(ctx, model, "load")
}

func (p imageProvider) invalidateFleet() {
	p.client.InvalidateFleet()
}

func (p imageProvider) holdReason(db *store.Store, model string) func(context.Context) (string, string) {
	return HoldReason(p.client, db, model)
}

// HoldReason asks Radiance why it holds a request for model it hasn't started: the model, or a
// member of its pool while none is resident, loading, being restored, waiting for room or failed to load; empty
// while it only waits its turn. failure is what the run fails with if the load keeps failing,
// empty unless Radiance's last try to load the model failed. One that found no memory waits for it
// only while other models hold some (crowded): on idle cards it would only fail again.
func HoldReason(client *radiance.Client, db *store.Store, model string) func(context.Context) (why, failure string) {
	return func(ctx context.Context) (string, string) {
		fleet, err := client.FleetLoad(ctx)
		if err != nil {
			return "", ""
		}
		cards, _ := cards(ctx, client)
		rows := modelRows(fleet, cards, model)
		if slices.ContainsFunc(rows, resident) {
			return "", ""
		}
		// A pool's failed member says nothing while another loads.
		if i := slices.IndexFunc(rows, func(m radiance.FleetModel) bool { return m.State == "loading" || m.State == "waiting" }); i > 0 {
			rows = rows[i:]
		}
		for _, m := range rows {
			switch m.State {
			case "loading":
				return loadLine(radiance.NameOfCard(ctx, db, m.ID, cards[m.ID]), m), ""
			case "waiting":
				if m.WaitingFor == "host memory" {
					return WaitingForMemory, ""
				}
				return WaitingForCard, ""
			case "failed":
				// Radiance's fleet fails a model it can't fit beside other models' memory as unsupported.
				if m.ErrorCode == "unsupported" && hostCrowded(fleet, cards, m) {
					return WaitingForMemory, radiance.LoadRefusal
				}
				failure := cmp.Or(radiance.LoadFailure(m.ErrorCode), loadFailed)
				if m.ErrorCode == "insufficient_memory" {
					if crowded(fleet, cards, m) {
						return WaitingForCard, failure
					}
					failure = loadFailed
				}
				return failure, failure
			}
		}
		return "", ""
	}
}

// loadFailed is why a run fails whose model couldn't load for a reason of its own.
var loadFailed = radiance.LoadFailure("load_failed")

// beside are the other models of m's server, without adapters and pools, which repeat a model's row.
func beside(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) []radiance.FleetModel {
	return slices.DeleteFunc(slices.Clone(fleet.Models), func(o radiance.FleetModel) bool {
		return o.Adapter || o.ID == m.ID || o.TextServer != m.TextServer || cards[o.ID].Virtual
	})
}

// crowded reports whether other models leave m fewer free cards than it spans, so its load may find
// memory once they go. A parked model is in the machine's memory and keeps no card. A model open on
// cards Radiance doesn't name may hold any of them.
func crowded(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) bool {
	held := map[string]bool{}
	for _, o := range beside(fleet, cards, m) {
		if o.State == "parked" {
			continue
		}
		if o.VRAMByCard == nil && (resident(o) || o.State == "loading") {
			return true
		}
		for card, bytes := range o.VRAMByCard {
			if bytes > 0 {
				held[card] = true
			}
		}
	}
	if m.TP == 0 || len(fleet.Cards) == 0 || m.TextServer {
		return len(held) > 0
	}
	free := 0
	for _, c := range fleet.Cards {
		if !held[strconv.Itoa(c.Card)] {
			free++
		}
	}
	return free < m.TP
}

// hostCrowded reports whether other models hold any of the machine's memory.
func hostCrowded(fleet radiance.Fleet, cards map[string]radiance.Model, m radiance.FleetModel) bool {
	return slices.ContainsFunc(beside(fleet, cards, m), func(o radiance.FleetModel) bool {
		return slices.Contains([]string{"resident", "loading", "parked", "closing"}, o.State) || o.VRAM() > 0
	})
}

// loadLine says Radiance is loading model m, named name, or restoring it from where it was parked:
// how far that has got, else how long its last one took.
func loadLine(name string, m radiance.FleetModel) string {
	line, last := "Loading "+name, m.LoadSeconds
	if m.Doing == "restoring" {
		line, last = "Restoring "+name, m.RestoreSeconds
	}
	if detail := loadDetail(m.LoadProgress); detail != "" {
		return line + detail
	}
	switch seconds := math.Round(last); {
	case last <= 0:
		return line
	case seconds < 60:
		return fmt.Sprintf("%s · Usually %.0f s", line, max(1, seconds))
	}
	return fmt.Sprintf("%s · Usually %.0f min", line, math.Round(last/60))
}

// FollowLoad gives show what reason says holds a request, empty for nothing, at once and every
// LoadPoll until ctx ends.
func FollowLoad(ctx context.Context, reason func(context.Context) (why, failure string), show func(why string)) {
	ticker := time.NewTicker(LoadPoll)
	defer ticker.Stop()
	for {
		why, _ := reason(ctx)
		if ctx.Err() != nil {
			return
		}
		show(why)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// loadDetail is how far a model's load has got, as Radiance reports it: the share of its weights
// read, or the phase before or after the read.
func loadDetail(p *radiance.LoadProgress) string {
	switch {
	case p == nil:
		return ""
	case p.Phase == "reading" && p.TotalBytes > 0:
		return fmt.Sprintf(" · %d%% Read", min(99, p.ReadBytes*100/p.TotalBytes))
	case p.Phase == "preparing":
		return " · Preparing"
	case p.Phase == "starting":
		return " · Starting"
	}
	return ""
}

// Run sends the job's image request, which fails with why Radiance held it once it has waited HoldLimit.
func (p imageProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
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
	delete(request, "response_format")
	cards, err := cards(ctx, p.client)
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
		reporter.loads("Loading " + radiance.NameOfCard(ctx, reporter.queue.db, loading, cards[loading]))
	})
	if previews == 0 {
		ctx = radiance.WithStarted(ctx, func() { _ = reporter.Started() })
	}
	reason := HoldReason(p.client, reporter.queue.db, model)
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
			watched := reporter.watchHold(attempt, stop, reason, previews > 0)
			err = p.client.Images(attempt, endpoint, body, func(image radiance.Image) error {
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
			watched()
			if held, ok := errors.AsType[HeldError](context.Cause(attempt)); ok {
				err = held
			}
			stop(nil)
			// A request Radiance couldn't take yet goes again, unless some images were already saved or
			// Radiance has refused it for refusalLimit; Dream's first goes back to wait instead.
			delay, again := resend(err, refusals)
			if saved == 0 && completed == 0 && reporter.sidestep(err, !again) {
				return err
			}
			if !again || completed > 0 || time.Since(first) > refusalLimit {
				break
			}
			if saved == 0 {
				if reporter.Yield() {
					return err
				}
			}
			if memoryWait(err) {
				refusals++
				if err := reporter.rest(ctx, err, delay); err != nil {
					return err
				}
				continue
			}
			if err := wait(ctx, delay); err != nil {
				return err
			}
		}
		saved += completed
		if err == nil && completed != size {
			return Reason{Text: fmt.Sprintf("The generator stopped after %d of %d images", saved, n)}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// defaultPartialImages picks how many intermediate VAE previews an image job asks Radiance for.
// Background Dream jobs and fast turbo/Chat batches skip extra intermediate decodes to cut latency.
func defaultPartialImages(job store.Job, request map[string]json.RawMessage, card radiance.Model) int {
	if job.Background() {
		return 0
	}
	var steps int
	_ = json.Unmarshal(request["num_inference_steps"], &steps)
	if steps <= 0 {
		steps = cmp.Or(card.Capabilities.ImageFixedSteps, int(requestDefault(card, "num_inference_steps")), card.Capabilities.ImageDefaultSteps)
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
	if json.Unmarshal(raw, &guidance) == nil && guided(card, guidance) {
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
	named := store.SettingsOf(sent, nil, nil).LoRAs
	var loras []json.RawMessage
	for _, d := range card.DefaultLoRAs() {
		if !slices.ContainsFunc(named, func(l store.LoRA) bool { return l.Name == d.Name }) {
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

func (imageProvider) Cancel(context.Context, store.Job) error { return nil }

func (imageProvider) startsOnEvent() {}

func (p videoProvider) Run(ctx context.Context, job store.Job, reporter *Reporter) error {
	request, err := parameters(job)
	if err != nil {
		return err
	}
	reason := HoldReason(p.client, reporter.queue.db, cmp.Or(job.Member, job.Model))
	parts := ClipParts(request)
	delete(request, partsField)
	if len(parts) > 0 {
		return p.runParts(ctx, job, request, parts, reporter, reason)
	}
	submit := submitVideo(ctx, reporter, reason, func(ctx context.Context) (radiance.Video, error) {
		return p.start(ctx, job, request)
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

// start sends a video request. A model's card states its fixed schedule only once the model has
// opened, so a job admitted before then may name a step count, which it goes again without.
func (p videoProvider) start(ctx context.Context, job store.Job, request map[string]json.RawMessage) (radiance.Video, error) {
	sent, err := p.alignFrames(ctx, job, request)
	if err != nil {
		return radiance.Video{}, err
	}
	video, err := p.client.StartVideo(ctx, sent)
	if !radiance.FixedSteps(err) {
		return video, err
	}
	// The result's settings come from request, so it drops them too.
	delete(request, "num_inference_steps")
	delete(sent, "num_inference_steps")
	return p.client.StartVideo(ctx, sent)
}

// alignFrames is the request sent for an H3 clip with a start or end picture: its prompt led by
// the line MiniMax's guide gives for those pictures. Radiance numbers reference pictures 1..M,
// then first_frame as M+1 and last_frame as M+2 (or M+1 without a first frame). The job keeps
// the prompt as written.
func (p videoProvider) alignFrames(ctx context.Context, job store.Job, request map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	var start, end bool
	var refImages int
	for _, ref := range job.References {
		switch ref.Role {
		case "start":
			start = true
		case "end":
			end = true
		case "reference":
			refImages++
		}
	}
	if !start && !end {
		return request, nil
	}
	cards, err := cards(ctx, p.client)
	if err != nil {
		return nil, err
	}
	return frameLine(cards[job.Model], start, end, refImages, request), nil
}

func frameLine(card radiance.Model, start, end bool, refImages int, request map[string]json.RawMessage) map[string]json.RawMessage {
	if card.Metadata.FamilyName != radiance.H3Family {
		return request
	}
	firstNum := refImages + 1
	line := fmt.Sprintf("For the target video, at 0.00 seconds into the target video, <Picture %d> (from [Shot 1]) is fully referenced.", firstNum)
	if end {
		seconds, ok := clipSeconds(card, request["seconds"])
		if !ok {
			return request
		}
		last := fmt.Sprintf("%.2f", seconds)
		line = fmt.Sprintf("How the reference pictures align with the target video \u2014 <Picture %d> (from [Shot 1]) aligns with the %s-second mark of the target video.", firstNum, last)
		if start {
			line = fmt.Sprintf("How the reference pictures align with the target video \u2014 Picture %d (from Shot 1) aligns with the 0.00-second mark of the target video; Picture %d (from Shot 1) aligns with the %s-second mark of the target video.", firstNum, firstNum+1, last)
		}
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	// The motion writer already leads a first-frame prompt with the line.
	prompt = strings.TrimSpace(strings.TrimPrefix(prompt, h3.FirstFrame))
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
	return length.Made(seconds), true
}

// refusalLimit is how long Studio sends a request again while Radiance refuses it, longer than
// Radiance takes to load a model; past it the job fails with Radiance's last refusal.
const refusalLimit = 15 * time.Minute

// refusalDelay is the first wait after Radiance finds no memory to load a model, doubling with each
// of refusalTries refusals: ten minutes in all, past the five an idle model of another app keeps a
// card for.
var refusalDelay = 20 * time.Second

const refusalTries = 5

// resend reports how long to wait before sending a refused request again, given how many times
// Radiance has refused to load the model: while it loads the model, is busy or can't be reached,
// after its Retry-After, or refusalTries times, each wait twice the last, while the load finds no
// memory, as every try may unload a model that is working.
func resend(err error, refusals int) (time.Duration, bool) {
	if memoryWait(err) {
		return refusalDelay << refusals, refusals < refusalTries
	}
	return radiance.Again(err)
}

// memoryWait reports a run that failed only because its model couldn't load beside what other
// models hold: Radiance refusing the load, finding too little memory, or holding it waiting for
// memory past HoldLimit or LoadFailLimit. Another try may well succeed once that memory is freed.
// A load that found no memory with no other model holding any fails as loadFailed instead (HoldReason).
func memoryWait(err error) bool {
	return hostMemory(err) || cardMemory(err)
}

// hostMemory reports a memoryWait for the machine's own memory.
func hostMemory(err error) bool {
	held, ok := errors.AsType[HeldError](err)
	return radiance.Refused(err) || ok && (held.Why == WaitingForMemory || held.Why == radiance.LoadRefusal)
}

// cardMemory reports a memoryWait for a graphics card's.
func cardMemory(err error) bool {
	const code = "insufficient_memory"
	response, answered := errors.AsType[*radiance.HTTPError](err)
	held, ok := errors.AsType[HeldError](err)
	return answered && response.Code == code || ok && (held.Why == WaitingForCard || held.Why == radiance.LoadFailure(code))
}

// submitVideo is a video job's submit, which tries again while Radiance is loading or unreachable.
// Radiance answers only once the model is open, so the submit is held for what reason says
// meanwhile and withdrawn once it has been held too long or the load keeps failing.
func submitVideo(ctx context.Context, reporter *Reporter, reason func(context.Context) (string, string), start func(context.Context) (radiance.Video, error)) func() (string, error) {
	return func() (string, error) {
		first := time.Now()
		refusals := 0
		for {
			id, err := reporter.Submit(func(ctx context.Context) (string, error) {
				ctx, stop := context.WithCancelCause(ctx)
				defer stop(nil)
				defer reporter.watchHold(ctx, stop, reason, false)()
				video, err := start(ctx)
				if held, ok := errors.AsType[HeldError](context.Cause(ctx)); ok {
					return "", held
				}
				if err == nil && video.ID == "" {
					err = errors.New("Radiance returned no video job ID")
				}
				return video.ID, err
			})
			delay, again := resend(err, refusals)
			if reporter.sidestep(err, !again) || !again || time.Since(first) > refusalLimit {
				return id, err
			}
			if reporter.Yield() {
				return id, err
			}
			if memoryWait(err) {
				refusals++
				if err := reporter.rest(ctx, err, delay); err != nil {
					return "", err
				}
				continue
			}
			if err := reporter.checkHold(ctx, reason); err != nil {
				reporter.sidestep(err, false)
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
	reporter *Reporter, reason func(context.Context) (string, string), record func(radiance.Video) (store.Media, error)) error {
	for {
		video, err := client.Video(ctx, id)
		// Radiance forgets its video jobs when it restarts, so a lost one is submitted again, once.
		if response, ok := errors.AsType[*radiance.HTTPError](err); ok && response.Status == http.StatusNotFound {
			again, claimErr := reporter.Resubmit()
			if claimErr != nil {
				return claimErr
			}
			if !again {
				return Reason{"The generator lost this video twice — try again", err}
			}
			if id, err = submit(); err != nil {
				return err
			}
			continue
		}
		switch {
		case err != nil && !radiance.Temporary(err):
			return err
		case err == nil:
			switch video.Status {
			case "failed":
				return video.Failure()
			case "completed":
				saved, err := record(video)
				if err != nil {
					return err
				}
				// A download that drops fetches the same video again; once kept, Radiance's copy goes.
				err = reporter.SaveFrom(ctx, saved, func() (io.ReadCloser, error) { return client.VideoContent(ctx, id) })
				if err == nil {
					reporter.Kept(func(ctx context.Context) error { return client.CancelVideo(ctx, id) })
					return nil
				}
				if !radiance.Temporary(err) {
					return err
				}
			case "queued":
				reporter.Waiting()
				if reporter.Yield() {
					return context.Canceled
				}
				if err := reporter.checkHold(ctx, reason); err != nil {
					reporter.sidestep(err, false)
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
				reporter.Phase(video.Phase)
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
	model, err := json.Marshal(cmp.Or(job.Member, job.Model))
	request["model"] = model
	if job.Background() {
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
