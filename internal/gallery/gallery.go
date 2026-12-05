// Package gallery describes and embeds gallery media in the background, so search, tags, titles
// and Similar can find it. Work follows media events and known retry times; nothing polls, and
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
	db        *store.Store
	files     *media.Files
	radiance  Radiance
	hub       *events.Hub
	vision    string
	embedding string
	// Version names the caption instructions and model; a pass redoes captions from others.
	Version string
	wake    chan struct{}
	vectors *vectorCache
	// reported is when Run last told administrators what is left; unreported marks work since.
	reported   time.Time
	unreported bool
}

const instruction = `Describe this image for a searchable media library. Reply with JSON only, in this shape: {"title": "...", "caption": "...", "tags": ["..."]}.
title: a plain title of at most six words.
caption: one or two plain sentences on what the image shows: subject, setting, composition, lighting and style.
tags: up to 15 short lowercase tags of one or two words each, for what is visible.
Describe only what the image shows.`

// backfillPause spaces out items older than a day, so catching up an archive stays gentle.
const backfillPause = 5 * time.Second

// New returns nil when neither model is set: the gallery then has no captions, tags or Similar.
func New(db *store.Store, files *media.Files, client Radiance, hub *events.Hub, vision, embedding string) *Service {
	if vision == "" && embedding == "" {
		return nil
	}
	sum := sha256.Sum256([]byte(vision + "\x00" + instruction))
	s := &Service{db: db, files: files, radiance: client, hub: hub, vision: vision, embedding: embedding,
		Version: hex.EncodeToString(sum[:6]), wake: make(chan struct{}, 1), vectors: newVectorCache(4)}
	// New media wakes the worker, and so does a job ending, since it waits for an idle queue.
	for _, event := range []string{"media.created", "media.restored", "legacy.imported", "dream.card", "job.done", "job.failed", "job.cancelled"} {
		hub.Observe(event, func(int64, any) { s.signal() })
	}
	return s
}

func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Run describes and embeds new media until ctx ends. It works only while the queue is idle,
// leaving the GPU to people, and backs off while Radiance can't be reached.
func (s *Service) Run(ctx context.Context) {
	if s.embedding != "" {
		if err := s.db.KeepVectors(ctx, s.embedding); err != nil {
			slog.Warn("Gallery vectors", "error", err)
		}
	}
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	var backoff time.Duration
	for ctx.Err() == nil {
		worked, backfill, err := s.step(ctx)
		s.report(ctx, worked)
		var due time.Time
		wake := s.wake
		switch {
		case err != nil && ctx.Err() == nil:
			// New media can't end a backoff: it waits for the same Radiance.
			backoff = min(max(2*backoff, 5*time.Second), 5*time.Minute)
			slog.Warn("Gallery description", "error", err, "retry", backoff)
			due, wake = time.Now().Add(backoff), nil
		case worked && !backfill:
			backoff = 0
			continue
		case worked:
			backoff, due = 0, time.Now().Add(backfillPause)
		default:
			backoff = 0
			if due, err = s.db.NextRetry(ctx); err != nil {
				due = time.Now().Add(time.Minute)
			}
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

// report tells administrators what the pass has left, at most once a second while it works and
// once more when it stops.
func (s *Service) report(ctx context.Context, worked bool) {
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

// step does one caption and one batch of vectors while the queue is idle, reporting whether it
// worked and whether that was old media. An error means Radiance can't be reached.
func (s *Service) step(ctx context.Context) (bool, bool, error) {
	if idle, err := s.db.QueueIdle(ctx); err != nil || !idle {
		return false, false, err
	}
	worked, recent := false, time.Now().Add(-24*time.Hour).UnixMilli()
	backfill := true
	if s.vision != "" {
		item, err := s.db.Undescribed(ctx)
		if err == nil {
			worked, backfill = true, item.CreatedAt < recent
			err = s.describe(ctx, item)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return worked, backfill, err
		}
	}
	if s.embedding != "" {
		items, err := s.db.Unembedded(ctx, 8)
		if err != nil {
			return worked, backfill, err
		}
		if len(items) > 0 {
			return true, backfill && items[0].CreatedAt < recent, s.embed(ctx, items)
		}
	}
	return worked, backfill, nil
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
	request, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	reply, err := s.radiance.VisionReply(request, s.vision, prompt, []string{image}, 400)
	if unreachable(err) {
		return err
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
	request, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	vectors, err := s.radiance.EmbedImages(request, s.embedding, images)
	switch {
	case unreachable(err):
		return err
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

// unreachable reports Radiance being out of reach or busy (429, 503), which holds all work;
// any other failure counts against the item alone.
func unreachable(err error) bool {
	var response *radiance.HTTPError
	if !errors.As(err, &response) {
		return err != nil
	}
	return response.Status == 429 || response.Status == 503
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
