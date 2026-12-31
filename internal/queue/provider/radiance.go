// Package provider makes jobs on Radiance: images, videos, audio and upscales, each sent, followed and
// saved through the run's queue.Reporter.
package provider

import (
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// The queue takes what each provider can do from its methods and goes without one it lacks, such as a
// check at admission, so a method that no longer fits must not compile.
var (
	_ queue.CheckProvider     = (*audioProvider)(nil)
	_ queue.FleetProvider     = imageProvider{}
	_ queue.PreloadProvider   = imageProvider{}
	_ queue.HoldProvider      = imageProvider{}
	_ queue.EventProvider     = imageProvider{}
	_ queue.AccountProvider   = (*Upscale)(nil)
	_ queue.CheckProvider     = (*Upscale)(nil)
	_ queue.CatalogueProvider = (*Upscale)(nil)
)

// Radiance is the providers of images, audio and videos, which ask after a video every videoInterval.
func Radiance(db *store.Store, files *media.Files, client *radiance.Client, videoInterval time.Duration) map[string]queue.Provider {
	return map[string]queue.Provider{
		"image": imageProvider{client, db},
		"audio": &audioProvider{client, db},
		"video": videoProvider{client, db, files, videoInterval},
	}
}

func result(job jobs.Job, request map[string]json.RawMessage, kind, mime, size string, duration float64, seed *uint64, served string) (items.Media, error) {
	sent, err := json.Marshal(request)
	settings := provenance.SettingsOf(sent, job.References, job.LoRATriggers)
	if seed != nil {
		settings.Seed = (*provenance.Seed)(seed)
	}
	if served != "" && served != job.Model {
		settings.Served = served
	}
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	width, height := radiance.Size(size)
	return items.Media{
		AccountID: job.AccountID, Kind: kind, MIME: mime, Width: width, Height: height,
		Duration: duration, Prompt: prompt, Model: job.Model, Settings: settings, Fallback: job.Fallback,
		ParentID: job.ParentID,
	}, err
}
