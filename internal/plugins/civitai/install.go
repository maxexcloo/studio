package civitai

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/downloader"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// install downloads a LoRA version's model file into Radiance's lora-dir, checked against the
// SHA-256 Civitai publishes. Radiance serves converted models, so checkpoints aren't installed.
func (s *service) install(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !s.Downloads(w, a) {
		return
	}
	if s.Library.Download == nil {
		plugin.Problem(w, 409, "Enable the Library plugin to install files")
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
	file := weights(v.modelVersion)
	if file == nil || file.DownloadURL == "" {
		plugin.Problem(w, 404, "Civitai lists no file for this version")
		return
	}
	d, err := s.Library.Download(r.Context(), downloader.Request{URL: file.DownloadURL, Directory: "loras",
		Name: file.Name, SHA256: file.Hashes.SHA256})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}
