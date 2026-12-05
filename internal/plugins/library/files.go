package library

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/maxexcloo/studio/internal/downloader"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// files lists the model and LoRA files beside Radiance and the downloads in flight.
func (l library) files(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	listing, err := l.Downloader.List(r.Context())
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 200, listing)
}

// addFile downloads a Hugging Face or Civitai link. Radiance finds a LoRA in its lora-dir on
// the next request that names it, so a finished download is usable without a restart.
func (l library) addFile(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form struct {
		URL       string `json:"url"`
		Directory string `json:"directory"`
		Name      string `json:"name,omitempty"`
		SHA256    string `json:"sha256,omitempty"`
	}
	if !l.Downloads(w, a) || !plugin.Decode(w, r, &form) {
		return
	}
	link, err := url.Parse(form.URL)
	if err != nil || len(form.URL) > 2048 {
		plugin.Problem(w, 400, "Give a Hugging Face or Civitai download link")
		return
	}
	// A Hugging Face page link names the same file as its download link.
	if link.Host == "huggingface.co" {
		link.Path = strings.Replace(link.Path, "/blob/", "/resolve/", 1)
	}
	if form.Name == "" {
		form.Name = path.Base(link.Path)
	}
	d, err := l.download(r.Context(), downloader.Request{URL: link.String(), Directory: form.Directory, Name: form.Name, SHA256: form.SHA256})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}

func (l library) removeFile(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	directory, name := r.PathValue("directory"), r.PathValue("name")
	if err := l.Downloader.Remove(r.Context(), directory, name); err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	removed := map[string]string{"directory": directory, "name": name}
	for _, id := range l.administrators(r.Context()) {
		l.Publish(id, "file.removed", removed)
	}
	plugin.JSON(w, 200, removed)
}

// cancelDownload stops a download in flight, or clears a finished one from the list.
func (l library) cancelDownload(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !l.Downloads(w, a) {
		return
	}
	d, err := l.Downloader.Cancel(r.Context(), r.PathValue("id"))
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	l.announce(r.Context(), d)
	plugin.JSON(w, 200, d)
}

// download starts a download and follows it, telling administrators how it goes.
func (l library) download(ctx context.Context, request downloader.Request) (downloader.Download, error) {
	d, err := l.Downloader.Start(ctx, request)
	if err == nil {
		go l.follow(d.ID)
	}
	return d, err
}

func (l library) follow(id string) {
	err := l.Downloader.Follow(l.Context, id, func(d downloader.Download) {
		l.announce(l.Context, d)
	})
	if err != nil && l.Context.Err() == nil {
		slog.Warn("Studio stopped following a download", "id", id, "error", err)
	}
}

// followRunning picks up downloads that were running when Studio started.
func (l library) followRunning(ctx context.Context) {
	listing, err := l.Downloader.List(ctx)
	if err != nil {
		slog.Warn("Studio could not list the downloader's downloads", "error", err)
		return
	}
	for _, d := range listing.Downloads {
		if d.Active() {
			go l.follow(d.ID)
		}
	}
}

func (l library) announce(ctx context.Context, d downloader.Download) {
	for _, id := range l.administrators(ctx) {
		l.Publish(id, "download", d)
	}
}

func (l library) administrators(ctx context.Context) []int64 {
	ids, err := l.Store.AccessRecipients(ctx, 0, "")
	if err != nil {
		slog.Error("find download event recipients", "error", err)
	}
	return ids
}
