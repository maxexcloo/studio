package civitai

import (
	"encoding/json"
	"net/http"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// install downloads a LoRA version's model file into Radiance's lora-dir, checked against the
// SHA-256 Civitai publishes. Radiance serves converted models, so checkpoints aren't installed.
func (s *service) install(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !s.Downloads(w, a) {
		return
	}
	v, ok := s.loadVersion(w, r, a)
	if !ok {
		return
	}
	if !isLora(v.Model.Type) {
		plugin.Problem(w, 400, "Studio installs LoRAs from Civitai")
		return
	}
	if early(v.modelVersion) {
		plugin.Problem(w, 422, "This version is in early access on Civitai, so Studio can't download it yet")
		return
	}
	file := weights(v.modelVersion)
	if file == nil || file.DownloadURL == "" {
		plugin.Problem(w, 404, "Civitai lists no file for this version")
		return
	}
	if file.PickleScan == "Danger" || file.VirusScan == "Danger" {
		plugin.Problem(w, 422, "Civitai's scan flagged this file, so Studio won't install it")
		return
	}
	metadata, _ := json.Marshal(s.loraMetadata(r.Context(), v, file))
	d, err := s.Library.Download(r.Context(), agent.Request{URL: file.DownloadURL, Directory: "loras",
		Name: loraFile(v.Model.Name, v.modelVersion), SHA256: file.Hashes.SHA256, Metadata: metadata})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}
