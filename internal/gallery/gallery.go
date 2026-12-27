// Package gallery describes and embeds gallery media in the background, so search, tags, titles
// and Similar can find it. Captions and vectors are separate passes, so cheap vectors never wait
// for captions. A finished job's results and imports are outlined from their prompt at once, until the vision
// pass describes them. Work follows media events and known retry times, paced by Radiance's Background;
// no request waits on Radiance but a search by meaning, whose exact matches come apart from it.
package gallery

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type Radiance interface {
	VisionReply(ctx context.Context, model, instruction string, images []string, tokens int) (string, error)
	Embed(ctx context.Context, model string, input []string) ([][]float64, error)
	EmbedImages(ctx context.Context, model string, images []string) ([][]float64, error)
	Catalogue(ctx context.Context, db *store.Store, account store.Account) ([]radiance.Model, error)
	Chat(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error)
}

type Service struct {
	db         *store.Store
	files      *media.Files
	radiance   Radiance
	background *radiance.Background
	hub        *events.Hub
	vision     string
	embedding  string
	hasModels  bool
	// titles is whether finished results are outlined from their prompts.
	titles bool
	// assistant chooses the chat model that outlines finished results.
	assistant *radiance.Assistant
	// Version names the vision model and captionVersion each caption is written under.
	Version string
	// Between holds Dream's next run and waits out its current one while model is loaded
	// (queue.BetweenDream), so captions can go between them; nil never does.
	Between func(ctx context.Context, model string) (done func(), ok bool)
	// captioning holds the items a pass is writing a caption for (Claim).
	captioning sync.Map
	// burst is when captions last went between Dream's runs; only the caption pass touches it.
	burst time.Time
	// wakes holds the caption and vector passes' wake channels.
	wakes [2]chan struct{}
	// finished holds jobs whose results wait to be outlined, oldest first, up to maxFinished; ready
	// wakes the outline pass.
	finishedMu sync.Mutex
	finished   []store.Job
	ready      chan struct{}
	vectors    *vectorCache
	queries    queryCache
	// reads holds, by account, whether the embedding model proved to read text and pictures alike.
	reads sync.Map
	// reported is when a pass last told administrators what is left; unreported marks work since.
	mu         sync.Mutex
	reported   time.Time
	unreported bool
}

// captionVersion is raised only when every caption is worth writing again: rewording the
// instructions keeps those already written.
const captionVersion = 1

// While Dream keeps the queue busy inside the background window, captions go between its runs for
// at most burstFor, every burstEvery.
const (
	burstFor   = time.Minute
	burstEvery = 5 * time.Minute
)

// DescriptionFields are the shared JSON field rules for vision-based gallery descriptions,
// reused by Dream's combined quality/caption pass so both write the same captions.
const DescriptionFields = `- title: a plain title of at most six words.
- caption: one or two plain sentences on what the image shows: subject, setting, composition, lighting and style.
- tags: up to 15 short lowercase tags of one or two words each, for what is visible.`

const instruction = "Describe this image for a searchable media library. Reply with JSON only, in this shape: {\"title\": \"...\", \"caption\": \"...\", \"tags\": [\"...\"]}.\n" +
	DescriptionFields + "\nDescribe only what the image shows."

const outlineInstruction = `You title and describe a finished picture or video for a searchable media library from the prompt it was made from (the user message). Reply with JSON only, in this shape: {"title": "...", "caption": "...", "tags": ["..."]}.
title: a Title Case title of two to five words naming the concrete subject and a distinguishing action, setting or detail, without generation settings or batch labels.
caption: one or two plain sentences on what it shows: subject, setting, composition, lighting and style.
tags: up to 15 short lowercase tags of one or two words each, for what it shows.
Leave out weights, model names and generation settings. Use American English spelling.`

// New returns nil when no background gallery work can run: neither vision nor embedding model is
// set, and prompt-based titles are off or have no assistant. A pass switched off runs as if its
// model were unset.
func New(db *store.Store, files *media.Files, client Radiance, background *radiance.Background, hub *events.Hub, models config.Models,
	switches config.Background, assistant *radiance.Assistant) *Service {
	hasModels := models.Vision != "" || models.Embedding != ""
	if !hasModels && (!switches.Titles || assistant == nil) {
		return nil
	}
	vision, embedding := models.Vision, models.Embedding
	if !switches.Captions {
		vision = ""
	}
	if !switches.Embeddings {
		embedding = ""
	}
	s := &Service{db: db, files: files, radiance: client, background: background, hub: hub, vision: vision, embedding: embedding, hasModels: hasModels, titles: switches.Titles, assistant: assistant,
		Version: vision + "/" + strconv.Itoa(captionVersion), wakes: [2]chan struct{}{make(chan struct{}, 1), make(chan struct{}, 1)}, ready: make(chan struct{}, 1), vectors: newVectorCache(4),
		queries: queryCache{vectors: map[string][]float32{}}}
	if vision != "" || embedding != "" {
		// New media wakes the passes, and so does a job ending, since captions wait for an idle queue.
		for _, event := range []string{store.MediaCreated.Name(), "dream.card", store.JobDone.Name(), store.JobFailed.Name(), store.JobCancelled.Name()} {
			hub.Observe(event, func(int64, any) { s.signal() })
		}
	}
	if embedding != "" {
		db.RankBest = s.best
		store.MediaDeleted.Observe(hub, func(account int64, deleted store.RemovedID) { s.vectors.remove(account, deleted.ID) })
		store.GalleryPurged.Observe(hub, func(account int64, purged store.IDs) { s.vectors.remove(account, purged.IDs...) })
	}
	if switches.Titles && assistant != nil {
		store.JobDone.Observe(hub, func(_ int64, job store.Job) { s.queueOutline(job) })
		// A file brought in with its prompt, as Civitai's are, is outlined as a job's results are.
		store.MediaCreated.Observe(hub, func(_ int64, item store.Media) {
			if item.Prompt != "" && item.ParentID == nil && imported[item.Origin] {
				s.queueOutline(store.Job{AccountID: item.AccountID, ResultIDs: []int64{item.ID}})
			}
		})
	}
	return s
}

// imported is the origins of files brought into Studio rather than made by a job.
var imported = map[string]bool{"upload": true, "share": true, "import": true, "civitai": true, "reddit": true}

// maxFinished bounds the jobs waiting to be outlined; past it the vision pass describes the rest.
const maxFinished = 10000

// queueOutline keeps a finished job's results for the outline pass.
func (s *Service) queueOutline(job store.Job) {
	s.finishedMu.Lock()
	if len(s.finished) < maxFinished {
		s.finished = append(s.finished, store.Job{AccountID: job.AccountID, ResultIDs: job.ResultIDs})
	} else {
		slog.Warn("Gallery outlines are behind; the vision pass describes this job's results", "job", job.ID)
	}
	s.finishedMu.Unlock()
	select {
	case s.ready <- struct{}{}:
	default:
	}
}

func (s *Service) nextOutline() (store.Job, bool) {
	s.finishedMu.Lock()
	defer s.finishedMu.Unlock()
	if len(s.finished) == 0 {
		return store.Job{}, false
	}
	job := s.finished[0]
	s.finished = s.finished[1:]
	return job, true
}

// Configured reports whether a vision or embedding model is configured for gallery descriptions.
func (s *Service) Configured() bool { return s != nil && s.hasModels }

func (s *Service) signal() {
	for _, wake := range s.wakes {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

// Run describes and embeds new media until ctx ends.
func (s *Service) Run(ctx context.Context) {
	var passes sync.WaitGroup
	if s.titles && s.assistant != nil {
		passes.Go(func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-s.ready:
					for job, ok := s.nextOutline(); ok && ctx.Err() == nil; job, ok = s.nextOutline() {
						if err := s.outline(ctx, job); err != nil && ctx.Err() == nil {
							slog.Warn("Gallery outline", "error", err)
						}
					}
				}
			}
		})
	}
	if s.vision != "" {
		passes.Go(func() { s.pass(ctx, "captions", s.wakes[0], s.caption) })
	}
	if s.embedding != "" {
		if err := s.db.KeepVectors(ctx, s.embedding); err != nil && ctx.Err() == nil {
			slog.Warn("Gallery vectors", "error", err)
		}
		passes.Go(func() { s.pass(ctx, "vectors", s.wakes[1], s.embedNext) })
	}
	passes.Wait()
}

// pass runs step until ctx ends, waiting for new media or the next retry once it finds nothing.
func (s *Service) pass(ctx context.Context, name string, wake chan struct{}, step func(context.Context) (bool, error)) {
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	slog.Info("Gallery pass starts", "pass", name)
	working := true
	for ctx.Err() == nil {
		worked, err := step(ctx)
		s.report(ctx, worked)
		if worked != working && err == nil && ctx.Err() == nil {
			working = worked
			if worked {
				slog.Info("Gallery pass works", "pass", name)
			} else {
				slog.Info("Gallery pass is idle", "pass", name)
			}
		}
		if worked && err == nil {
			continue
		}
		var due time.Time
		if err != nil && ctx.Err() == nil {
			slog.Warn("Gallery description", "error", err)
			due = time.Now().Add(time.Minute)
		} else if due, err = s.db.NextRetry(ctx); err != nil {
			due = time.Now().Add(time.Minute)
		}
		var fire <-chan time.Time
		if !due.IsZero() {
			timer.Reset(time.Until(due))
			fire = timer.C
		}
		select {
		case <-ctx.Done():
		case <-wake:
		case <-fire:
		}
		timer.Stop()
	}
}

// report tells administrators what the passes have left, at most once a second while they work
// and once more when they stop.
func (s *Service) report(ctx context.Context, worked bool) {
	s.mu.Lock()
	s.unreported = s.unreported || worked
	if !s.unreported || worked && time.Since(s.reported) < time.Second {
		s.mu.Unlock()
		return
	}
	s.reported, s.unreported = time.Now(), false
	s.mu.Unlock()
	// No account and no group leave the administrators.
	admins, err := s.db.AccessRecipients(ctx, 0, "")
	if err != nil {
		s.mu.Lock()
		s.unreported = true
		s.mu.Unlock()
		if ctx.Err() == nil {
			slog.Warn("Gallery description progress", "error", err)
		}
		return
	}
	if !slices.ContainsFunc(admins, s.hub.HasConnections) {
		return
	}
	status, err := s.Status(ctx)
	if err != nil {
		s.mu.Lock()
		s.unreported = true
		s.mu.Unlock()
		if ctx.Err() == nil {
			slog.Warn("Gallery description progress", "error", err)
		}
		return
	}
	for _, id := range admins {
		if s.hub.HasConnections(id) {
			descriptionsProgress.Publish(s.hub.Publish, id, status)
		}
	}
}

// caption describes the newest undescribed item while Studio's queue is idle, or a burst of them
// between Dream's runs, reporting whether there was one.
func (s *Service) caption(ctx context.Context) (bool, error) {
	idle, err := s.db.QueueIdle(ctx)
	if err != nil {
		return false, err
	}
	if !idle {
		return s.captionBetween(ctx)
	}
	item, err := s.db.Undescribed(ctx, s.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, s.describe(ctx, item)
}

// captionBetween describes items between Dream's runs, for at most burstFor every burstEvery, inside
// the background window while nobody waits on Studio and the vision model is already loaded.
func (s *Service) captionBetween(ctx context.Context) (worked bool, err error) {
	if s.Between == nil || !s.background.InWindow() || time.Since(s.burst) < burstEvery {
		return false, nil
	}
	if _, err := s.db.Undescribed(ctx, s.Version); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
		return false, err
	}
	done, ok := s.Between(ctx, s.vision)
	if !ok {
		return false, nil
	}
	defer done()
	s.burst = time.Now()
	// The last description may finish after burstFor, but not hold Dream long if Radiance stalls.
	burst, cancel := context.WithTimeout(ctx, 2*burstFor)
	defer cancel()
	for time.Since(s.burst) < burstFor {
		away, err := s.db.Away(ctx)
		if err != nil || !away {
			return worked, err
		}
		item, err := s.db.Undescribed(ctx, s.Version)
		if errors.Is(err, sql.ErrNoRows) {
			break
		}
		if err != nil {
			return worked, err
		}
		if err := s.describe(burst, item); err != nil || burst.Err() != nil {
			return worked, err
		}
		worked = true
	}
	return worked, nil
}

// embedNext embeds the newest items without a vector, reporting whether there were any.
func (s *Service) embedNext(ctx context.Context) (bool, error) {
	limit := 8
	if radiance.CloudModel(s.embedding) {
		// Gemini Embedding 2 takes at most six images a request.
		limit = 6
	}
	items, err := s.db.Unembedded(ctx, limit)
	if err != nil || len(items) == 0 {
		return false, err
	}
	return true, s.embed(ctx, items)
}

// Claim takes an item to caption, for the pass whose turn it is, until done; ok is false when another
// pass is writing its caption or has written it under this Version.
func (s *Service) Claim(ctx context.Context, id int64) (done func(), ok bool) {
	if _, taken := s.captioning.LoadOrStore(id, true); taken {
		return nil, false
	}
	done = func() { s.captioning.Delete(id) }
	if version, err := s.db.Described(ctx, id); err != nil || version == s.Version {
		done()
		return nil, false
	}
	return done, true
}

func (s *Service) describe(ctx context.Context, item store.Media) error {
	ctx = radiance.WithJob(ctx, "caption")
	image, err := s.files.ThumbnailURL(item, 1<<20)
	if err != nil {
		return s.db.RetryLater(ctx, item.ID, "describe")
	}
	prompt := instruction
	if item.Prompt != "" {
		prompt += "\nThe prompt it was made from, as context only: " + radiance.Truncate(item.Prompt, 1000)
	}
	var reply string
	var claimed bool
	release := func() {}
	defer func() { release() }()
	err = s.background.Do(ctx, radiance.Vision, s.vision, func(ctx context.Context) (err error) {
		// Dream's check may have captioned it while this waited its turn.
		var done func()
		if done, claimed = s.Claim(ctx, item.ID); !claimed {
			return nil
		}
		release = done
		ctx, cancel := context.WithTimeout(radiance.WithJSONObject(ctx), 2*time.Minute)
		defer cancel()
		reply, err = s.radiance.VisionReply(ctx, s.vision, prompt, []string{image}, 400)
		return err
	})
	// A busy Radiance holds the item for Background's next turn.
	if radiance.Busy(err) || ctx.Err() != nil || err == nil && !claimed {
		return nil
	}
	d, ok := parse(reply)
	if err != nil || !ok {
		return s.db.RetryLater(ctx, item.ID, "describe")
	}
	saved, err := s.db.Describe(ctx, item.ID, s.Version, d)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err == nil {
		store.MediaUpdated.Publish(s.hub.Publish, saved.AccountID, saved)
	}
	return err
}

// outline gives a finished job's visible results, or an imported item, a title, caption and tags from their prompt with
// the assistant model or a chat model already open on Radiance, never the vision model. Without
// one they wait for the vision pass.
func (s *Service) outline(ctx context.Context, job store.Job) error {
	ctx = radiance.WithJob(ctx, "gallery-title")
	if !s.titles || s.assistant == nil {
		return nil
	}
	var items []store.Media
	for _, id := range job.ResultIDs {
		item, err := s.db.Media(ctx, job.AccountID, id)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if item.Prompt != "" && !item.Hidden && item.Caption == "" {
			items = append(items, item)
		}
	}
	outlines := map[string]store.Description{}
	for _, item := range items {
		d, ok := outlines[item.Prompt]
		if !ok {
			var err error
			if d, ok, err = s.write(ctx, job.AccountID, item.Prompt); err != nil || !ok {
				return err
			}
			outlines[item.Prompt] = d
		}
		saved, err := s.db.Outline(ctx, item.ID, d)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		store.MediaUpdated.Publish(s.hub.Publish, saved.AccountID, saved)
	}
	return nil
}

// write asks a free resident Radiance chat model for a title, caption and tags from prompt when
// Studio's queue is idle, falling back to the cloud assistant model (or a resident local model
// while cloud is out); ok is false when none was ready, Radiance was busy or the reply was
// unusable twice.
func (s *Service) write(ctx context.Context, account int64, prompt string) (d store.Description, ok bool, err error) {
	messages := []radiance.ChatMessage{{Role: "system", Content: outlineInstruction}, {Role: "user", Content: radiance.Truncate(prompt, 1000)}}
	ctx = radiance.WithBackground(ctx)
	ctx = s.prefer(ctx, account)
	_, err = radiance.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if idle, ierr := s.db.QueueIdle(ctx); ierr == nil && idle && !radiance.CloudModel(s.assistant.Preferred(ctx).ID) {
			if reply, rerr := s.resident(ctx, account, messages); rerr == nil {
				return reply, nil
			}
		}
		model, _ := s.assistant.For(ctx)
		reply, ok, err := s.assistant.AskCloud(radiance.Fit(ctx, radiance.Model{ID: model}), messages)
		if !ok && err == nil {
			reply, err = s.resident(ctx, account, messages)
		}
		return reply, err
	}, func(raw *outlineReply) string {
		if d, ok = raw.description(); !ok {
			return `Your reply had no "caption".`
		}
		return ""
	})
	if errors.Is(err, errNoWriter) || errors.Is(err, radiance.ErrUnusable) || radiance.Busy(err) || ctx.Err() != nil {
		return d, false, nil
	}
	return d, err == nil, err
}

// prefer has ctx try the account's uncensored text model first, where it asked for that.
func (s *Service) prefer(ctx context.Context, account int64) context.Context {
	a, err := s.db.EnabledAccount(ctx, account)
	if err != nil {
		return ctx
	}
	model := s.assistant.Prefers(ctx, s.radiance, s.db, a)
	if model.ID == s.vision {
		return ctx
	}
	return radiance.WithPreferred(ctx, model)
}

// errNoWriter is no chat model open on Radiance to outline with.
var errNoWriter = errors.New("no text model is open")

// resident answers messages with a chat model already open on Radiance, fitted to its card;
// errNoWriter without one.
func (s *Service) resident(ctx context.Context, account int64, messages []radiance.ChatMessage) (reply string, err error) {
	a, err := s.db.EnabledAccount(ctx, account)
	if err != nil {
		return "", err
	}
	models, err := s.radiance.Catalogue(ctx, s.db, a)
	if err != nil {
		return "", err
	}
	model, ok := s.assistant.Local(ctx, slices.DeleteFunc(models, func(m radiance.Model) bool { return m.ID == s.vision }), "", false)
	if !ok {
		return "", errNoWriter
	}
	err = s.background.Do(ctx, radiance.Text, model, func(ctx context.Context) error {
		ctx, cancel := context.WithTimeout(radiance.FitTo(ctx, models, model), time.Minute)
		defer cancel()
		message, err := s.radiance.Chat(ctx, model, messages, nil, nil)
		reply = message.Content
		return err
	})
	return reply, err
}

// outlineReply is a writer's title, caption and tags for an item.
type outlineReply struct {
	Title   string
	Caption string
	Tags    []string
}

func parse(reply string) (store.Description, bool) {
	var raw outlineReply
	if radiance.ReplyJSON(reply, &raw) != nil {
		return store.Description{}, false
	}
	return raw.description()
}

func (raw outlineReply) description() (store.Description, bool) {
	d := store.Description{Title: radiance.Truncate(strings.TrimSpace(raw.Title), 80), Caption: radiance.Truncate(strings.TrimSpace(raw.Caption), 600), Tags: []string{}}
	seen := map[string]bool{}
	for _, tag := range raw.Tags {
		tag = strings.Join(strings.Fields(strings.ToLower(tag)), " ")
		if tag != "" && utf8.RuneCountInString(tag) <= 40 && !seen[tag] && len(d.Tags) < 15 {
			seen[tag] = true
			d.Tags = append(d.Tags, tag)
		}
	}
	return d, d.Caption != ""
}

// embed embeds items in one request, and one at a time when the model's server rejects the batch, so one
// bad image holds back only itself.
func (s *Service) embed(ctx context.Context, items []store.Media) error {
	var images []string
	var kept []store.Media
	for _, item := range items {
		image, err := s.thumbnail(ctx, item)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			if err := s.db.RetryLater(ctx, item.ID, "embed"); err != nil {
				return err
			}
			continue
		}
		images, kept = append(images, image), append(kept, item)
	}
	if len(kept) == 0 {
		return nil
	}
	var vectors [][]float64
	err := s.background.Do(ctx, radiance.Embedding, s.embedding, func(ctx context.Context) (err error) {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		vectors, err = s.radiance.EmbedImages(ctx, s.embedding, images)
		return err
	})
	switch {
	case radiance.Busy(err) || ctx.Err() != nil:
		return nil
	case err != nil && len(kept) > 1:
		for _, item := range kept {
			if err := s.embed(ctx, []store.Media{item}); err != nil {
				return err
			}
		}
		return nil
	case err != nil:
		return s.db.RetryLater(ctx, kept[0].ID, "embed")
	}
	embedded := map[int64][]int64{}
	for i, item := range kept {
		vector := unit(vectors[i])
		err := s.db.SaveVector(ctx, item, s.embedding, vector)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		s.vectors.add(item.AccountID, item.ID, vector)
		embedded[item.AccountID] = append(embedded[item.AccountID], item.ID)
	}
	for account, ids := range embedded {
		store.MediaEmbedded.Publish(s.hub.Publish, account, store.IDs{IDs: ids})
	}
	return nil
}

// thumbnail is an item's thumbnail as the embedding model reads it.
func (s *Service) thumbnail(ctx context.Context, item store.Media) (string, error) {
	if radiance.CloudModel(s.embedding) {
		return s.files.ThumbnailJPEG(ctx, item)
	}
	return s.files.ThumbnailURL(item, 1<<20)
}

func unit(vector []float64) []float32 {
	var norm float64
	for _, v := range vector {
		norm += v * v
	}
	norm = math.Sqrt(norm)
	out := make([]float32, len(vector))
	for i, v := range vector {
		if norm > 0 {
			out[i] = float32(v / norm)
		}
	}
	return out
}
