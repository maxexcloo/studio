// Package gallery describes and embeds gallery media in the background, so search, tags, titles
// and Similar can find it. Captions and vectors are separate passes, so cheap vectors never wait
// for captions. Work follows media events and known retry times, paced by Radiance's Background;
// no request waits on Radiance.
package gallery

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type Radiance interface {
	VisionReply(ctx context.Context, model, instruction string, images []string, tokens int) (string, error)
	EmbedImages(ctx context.Context, model string, images []string) ([][]float64, error)
}

type Service struct {
	db         *store.Store
	files      *media.Files
	radiance   Radiance
	background *radiance.Background
	hub        *events.Hub
	vision     string
	embedding  string
	// Version names the caption instructions and model; a pass redoes captions from others.
	Version string
	// wakes holds the caption and vector passes' wake channels.
	wakes   [2]chan struct{}
	vectors *vectorCache
	// reported is when a pass last told administrators what is left; unreported marks work since.
	mu         sync.Mutex
	reported   time.Time
	unreported bool
}

const instruction = `Describe this image for a searchable media library. Reply with JSON only, in this shape: {"title": "...", "caption": "...", "tags": ["..."]}.
title: a plain title of at most six words.
caption: one or two plain sentences on what the image shows: subject, setting, composition, lighting and style.
tags: up to 15 short lowercase tags of one or two words each, for what is visible.
Describe only what the image shows.`

// New returns nil when neither model is set: the gallery then has no captions, tags or Similar.
func New(db *store.Store, files *media.Files, client Radiance, background *radiance.Background, hub *events.Hub, vision, embedding string) *Service {
	if vision == "" && embedding == "" {
		return nil
	}
	sum := sha256.Sum256([]byte(vision + "\x00" + instruction))
	s := &Service{db: db, files: files, radiance: client, background: background, hub: hub, vision: vision, embedding: embedding,
		Version: hex.EncodeToString(sum[:6]), wakes: [2]chan struct{}{make(chan struct{}, 1), make(chan struct{}, 1)}, vectors: newVectorCache(4)}
	// New media wakes the passes, and so does a job ending, since captions wait for an idle queue.
	for _, event := range []string{"media.created", "media.restored", "legacy.imported", "dream.card", "job.done", "job.failed", "job.cancelled"} {
		hub.Observe(event, func(int64, any) { s.signal() })
	}
	return s
}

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
	if s.vision != "" {
		passes.Go(func() { s.pass(ctx, "captions", s.wakes[0], s.caption) })
	}
	if s.embedding != "" {
		if err := s.db.KeepVectors(ctx, s.embedding); err != nil {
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
	defer s.mu.Unlock()
	s.unreported = s.unreported || worked
	if !s.unreported || worked && time.Since(s.reported) < time.Second {
		return
	}
	status, err := s.Status(ctx)
	// No account and no group leave the administrators.
	admins, recipientsErr := s.db.AccessRecipients(ctx, 0, "")
	if err = errors.Join(err, recipientsErr); err != nil {
		slog.Warn("Gallery description progress", "error", err)
		return
	}
	for _, id := range admins {
		s.hub.Publish(id, "descriptions.progress", status)
	}
	s.reported, s.unreported = time.Now(), false
}

// caption describes the newest undescribed item while Studio's queue is idle, reporting whether
// there was one.
func (s *Service) caption(ctx context.Context) (bool, error) {
	if idle, err := s.db.QueueIdle(ctx); err != nil || !idle {
		return false, err
	}
	item, err := s.db.Undescribed(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, s.describe(ctx, item)
}

// embedNext embeds the newest items without a vector, reporting whether there were any.
func (s *Service) embedNext(ctx context.Context) (bool, error) {
	items, err := s.db.Unembedded(ctx, 8)
	if err != nil || len(items) == 0 {
		return false, err
	}
	return true, s.embed(ctx, items)
}

func (s *Service) describe(ctx context.Context, item store.Media) error {
	image, err := s.files.ThumbnailURL(item, 1<<20)
	if err != nil {
		return s.db.RetryLater(ctx, item.ID, "describe")
	}
	prompt := instruction
	if item.Prompt != "" {
		prompt += "\nThe prompt it was made from, as context only: " + truncate(item.Prompt, 1000)
	}
	var reply string
	err = s.background.Do(ctx, radiance.Vision, s.vision, func(ctx context.Context) (err error) {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		reply, err = s.radiance.VisionReply(ctx, s.vision, prompt, []string{image}, 400)
		return err
	})
	// A busy Radiance holds the item for Background's next turn.
	if radiance.Busy(err) || ctx.Err() != nil {
		return nil
	}
	d, ok := parse(reply)
	if err != nil || !ok {
		return s.db.RetryLater(ctx, item.ID, "describe")
	}
	saved, err := s.db.Describe(ctx, item.ID, s.Version, d)
	if err == nil {
		s.hub.Publish(saved.AccountID, "media.updated", saved)
	}
	return err
}

func parse(reply string) (store.Description, bool) {
	var raw struct {
		Title   string
		Caption string
		Tags    []string
	}
	start, end := strings.Index(reply, "{"), strings.LastIndex(reply, "}")
	if start < 0 || end < start || json.Unmarshal([]byte(reply[start:end+1]), &raw) != nil {
		return store.Description{}, false
	}
	d := store.Description{Title: truncate(strings.TrimSpace(raw.Title), 80), Caption: truncate(strings.TrimSpace(raw.Caption), 600), Tags: []string{}}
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

// embed embeds items in one request, and one at a time when Radiance rejects the batch, so one
// bad image holds back only itself.
func (s *Service) embed(ctx context.Context, items []store.Media) error {
	var images []string
	var kept []store.Media
	for _, item := range items {
		image, err := s.files.ThumbnailURL(item, 1<<20)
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
	for i, item := range kept {
		vector := unit(vectors[i])
		if err := s.db.SaveVector(ctx, item, s.embedding, vector); err != nil {
			return err
		}
		s.vectors.add(item.AccountID, item.ID, vector)
	}
	return nil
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

func truncate(text string, length int) string {
	for i := range text {
		if length == 0 {
			return text[:i]
		}
		length--
	}
	return text
}
