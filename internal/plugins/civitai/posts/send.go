package posts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
)

const (
	stoppedProblem = "Studio stopped before this was posted. Nothing is on Civitai"
	unsureProblem  = "Civitai didn't answer, so Studio can't tell whether the draft was made"
	narrowProblem  = "This Civitai key can't see drafts. Look for it among your drafts on Civitai, and remove this if it isn't there"
	partProblem    = "Only some of this arrived, and Studio couldn't delete it. Delete the draft on Civitai"
	// createTime is how long Civitai may take to make a post of every file.
	createTime = 5 * time.Minute
	// uploadTime is how long one file may take to send.
	uploadTime = 30 * time.Minute
	// looks is how often Studio looks for a draft whose answer didn't come.
	looks = 5
)

// send uploads a post's files and makes its draft, and records how that ended.
func (s *Service) send(ctx context.Context, account int64, h holder, p Post, files []chosen, in draftForm) {
	p = s.make(ctx, account, h, p, files, in)
	if _, err := s.keep(ctx, account, p); err != nil {
		slog.Error("Studio could not record a post to Civitai", "account", account, "state", p.State, "error", err)
	}
}

func (s *Service) make(ctx context.Context, account int64, h holder, p Post, files []chosen, in draftForm) Post {
	fail := func(problem string) Post {
		p.State, p.Problem = failed, problem
		return p
	}
	from := map[string]int64{}
	if in.Prompts {
		known, err := loras.FromCivitai(ctx, s.Store)
		if err != nil {
			slog.Error("Studio could not read its LoRAs for a post to Civitai", "error", err)
			return fail("Studio could not read how these were made. Nothing is on Civitai")
		}
		for _, lora := range known {
			from[lora.ID] = lora.VersionID
		}
	}
	// An uploaded file shows nowhere until a post names it, so stopping here leaves nothing to see.
	images, uploads := make([]map[string]any, 0, len(files)), make([]string, 0, len(files))
	for i, file := range files {
		image, err := s.upload(ctx, h, file)
		if err != nil {
			if ctx.Err() != nil {
				return fail(stoppedProblem)
			}
			if said, ok := errors.AsType[plugin.InputError](err); ok {
				return fail(string(said))
			}
			return fail(problem("upload a file", err) + ". Nothing is on Civitai")
		}
		image["index"] = i
		if in.Prompts {
			image["meta"] = meta(file, from)
		}
		images, uploads = append(images, image), append(uploads, image["url"].(string))
	}
	input := map[string]any{"images": images, "publish": false}
	if in.Title != "" {
		input["title"] = in.Title
	}
	if in.Description != "" {
		// Civitai reads a description as HTML.
		input["detail"] = "<p>" + strings.ReplaceAll(html.EscapeString(in.Description), "\n", "<br>") + "</p>"
	}
	calls, err := s.site.ProceduresWithin(h.key, createTime)
	if err != nil {
		return fail(silent)
	}
	// Kept before the post is asked for, these find it should the answer never come.
	p.uploads = uploads
	if kept, err := s.keep(ctx, account, p); err != nil {
		slog.Error("Studio could not record a post to Civitai", "error", err)
		return fail("Studio could not keep track of this post. Nothing is on Civitai")
	} else {
		p = kept
	}
	var made struct {
		ID       int64   `json:"id"`
		ImageIDs []int64 `json:"imageIds"`
	}
	err = calls.Call(ctx, "POST", "post.createWithImages", input, &made)
	if err == nil && made.ID > 0 {
		p.civitai, p.State = made.ID, draft
		if made.ImageIDs != nil && len(made.ImageIDs) < len(uploads) {
			return s.withdraw(ctx, h, p)
		}
		return p
	}
	if ctx.Err() != nil {
		p.State, p.Problem = unsure, unsureProblem
		return p
	}
	if err == nil {
		err = errors.New("Civitai made a post and didn't say which")
	}
	// Civitai deletes a post it couldn't finish. One it turned down is looked for once, in case that failed too.
	tries, why := looks, problem("make a post", err)
	if settled(err) {
		tries = 1
	}
	found, looked := s.find(ctx, h, p.uploads, tries)
	switch {
	case found.ID > 0:
		p.civitai, p.State = found.ID, draft
		if found.ImageCount < len(uploads) {
			return s.withdraw(ctx, h, p)
		}
		return p
	case settled(err):
		return fail(why + ". Nothing is on Civitai")
	}
	// A post Civitai is still making wouldn't be there yet, so not finding it proves nothing so soon.
	p.State, p.Problem = unsure, unsureProblem
	if !h.seesDrafts() {
		p.Problem = unsureProblem + ". " + narrowProblem
	} else if looked != nil {
		slog.Warn("Studio could not look for a post on Civitai", "error", looked)
	}
	return p
}

// settled reports whether an error proves Civitai made nothing: it turned the request down, or never got it.
func settled(err error) bool {
	if upstream, ok := errors.AsType[*remote.Error](err); ok {
		return upstream.Status >= 400 && upstream.Status < 500 && upstream.Status != 408
	}
	unsent, ok := errors.AsType[*net.OpError](err)
	return ok && unsent.Op == "dial"
}

// withdraw deletes a post that only part of its files reached.
func (s *Service) withdraw(ctx context.Context, h holder, p Post) Post {
	if err := s.erase(ctx, h, p.civitai); err != nil {
		slog.Warn("Studio could not delete an unfinished post on Civitai", "error", err)
		p.State, p.Problem = draft, partProblem
		return p
	}
	p.civitai, p.State, p.Problem = 0, failed, "Only some of this arrived, so Studio deleted it. Nothing is on Civitai"
	return p
}

// foundPost is a draft as Civitai lists it.
type foundPost struct {
	ID         int64 `json:"id"`
	ImageCount int   `json:"imageCount"`
	Images     []struct {
		URL string `json:"url"`
	} `json:"images"`
}

// find looks among the account's newest drafts for the one holding any of these uploads, waiting between
// tries for one still being made.
func (s *Service) find(ctx context.Context, h holder, uploads []string, tries int) (foundPost, error) {
	if !h.seesDrafts() {
		return foundPost{}, nil
	}
	calls, err := s.site.Procedures(h.key)
	if err != nil {
		return foundPost{}, err
	}
	var best foundPost
	for try := range tries {
		if try > 0 {
			select {
			case <-ctx.Done():
				return best, ctx.Err()
			case <-time.After(s.pause):
			}
		}
		var page struct {
			Items []foundPost `json:"items"`
		}
		err = calls.Call(ctx, "GET", "post.getInfinite", map[string]any{"username": h.username, "draftOnly": true, "pending": true,
			"browsingLevel": 31, "limit": 20, "sort": "Newest", "period": "AllTime"}, &page)
		for _, each := range page.Items {
			for _, image := range each.Images {
				if slices.Contains(uploads, image.URL) {
					best = each
				}
			}
		}
		if best.ImageCount >= len(uploads) {
			return best, nil
		}
	}
	return best, err
}

// upload sends one item's file, without the metadata in it: Civitai would read the prompt from there. It gives
// the file as a post names it.
func (s *Service) upload(ctx context.Context, h holder, each chosen) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, uploadTime)
	defer cancel()
	file, mime, err := s.Media.Clean(ctx, each.shown)
	if errors.Is(err, media.ErrNoClean) {
		return nil, plugin.InputError("Studio couldn't take the metadata out of a file, so it posted nothing")
	}
	if err != nil {
		return nil, fmt.Errorf("open an item's file: %w", err)
	}
	defer file.Close()
	if !slices.Contains(takes, mime) {
		return nil, plugin.InputError("Civitai doesn't take one of these files. Nothing was posted")
	}
	size, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	if each.shown.Kind == "image" && size > maxPicture || size > maxClip {
		return nil, plugin.InputError("One of these files is larger than Civitai takes, 50 MB for a picture and 2 GB for a clip. Nothing was posted")
	}
	client, err := remote.New(s.site.Client.Base.String(), h.key, 30*time.Second)
	if err != nil {
		return nil, err
	}
	asked, _ := json.Marshal(map[string]string{"contentType": mime})
	var place struct {
		ID        string `json:"id"`
		UploadURL string `json:"uploadURL"`
	}
	if err := client.JSON(ctx, "POST", "/image-upload", asked, &place); err != nil {
		return nil, err
	}
	to, err := url.Parse(place.UploadURL)
	if err != nil || place.ID == "" || to.Host == "" || to.Scheme != "https" && to.Scheme != s.site.Client.Base.Scheme {
		return nil, errors.New("Civitai gave no place to upload to")
	}
	// The address carries its own permission, so the key stays out of it.
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, to.String(), io.NopCloser(file))
	if err != nil {
		return nil, errors.New("Civitai gave no place to upload to")
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", mime)
	res, err := s.site.Download.Do(req)
	if err != nil {
		// Its words would name the address, which anyone could upload through.
		if failure, ok := errors.AsType[*url.Error](err); ok {
			err = failure.Err
		}
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("the upload was answered HTTP %d", res.StatusCode)
	}
	details := map[string]any{"width": each.shown.Width, "height": each.shown.Height, "size": size}
	if each.shown.Kind == "video" {
		details["duration"] = each.shown.Duration
	}
	return map[string]any{"url": place.ID, "type": each.shown.Kind, "mimeType": mime, "width": each.shown.Width, "height": each.shown.Height,
		"sizeKB": math.Round(float64(size) / 1024), "metadata": details}, nil
}

// meta is how an item was made, in the words Civitai reads, with the LoRAs that came from it by version.
func meta(each chosen, from map[string]int64) map[string]any {
	m, settings := each.item, each.item.Settings
	out := map[string]any{}
	words := func(name, value string) {
		if value != "" {
			out[name] = value
		}
	}
	words("prompt", m.Prompt)
	words("negativePrompt", settings.Negative)
	words("sampler", settings.Sampler)
	words("Model", m.ModelName)
	if settings.Steps != nil {
		out["steps"] = *settings.Steps
	}
	if settings.Guidance != nil {
		out["cfgScale"] = *settings.Guidance
	}
	// Civitai reads a seed as a browser's number, which a larger one would come out of changed.
	if settings.Seed != nil && *settings.Seed < 1<<53 {
		out["seed"] = uint64(*settings.Seed)
	}
	var used []map[string]any
	for _, lora := range settings.LoRAs {
		if version := from[lora.Name]; version > 0 {
			used = append(used, map[string]any{"type": "lora", "modelVersionId": version, "weight": lora.Strength})
		}
	}
	if used != nil {
		out["civitaiResources"] = used
	}
	return out
}
