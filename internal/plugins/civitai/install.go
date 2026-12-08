package civitai

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"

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
	d, err := s.Library.Download(r.Context(), agent.Request{URL: file.DownloadURL, Directory: "loras",
		Name: file.Name, SHA256: file.Hashes.SHA256, Metadata: loraMetadata(v, file)})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}

// loraMetadata is what Civitai says of a LoRA, in ComfyUI-Lora-Manager's metadata format, which
// studio-agent writes beside the file and Radiance lists with it; Studio's own keys sit in studio.
func loraMetadata(v versionDetail, file *modelFile) json.RawMessage {
	civitai := map[string]any{"id": v.ID, "modelId": v.ModelID, "name": v.Name, "baseModel": v.BaseModel}
	if len(v.TrainedWords) > 0 {
		civitai["trainedWords"] = v.TrainedWords
	}
	metadata := map[string]any{
		"file_name": strings.TrimSuffix(file.Name, path.Ext(file.Name)), "model_name": v.Model.Name,
		"base_model": v.BaseModel, "from_civitai": true, "sha256": strings.ToLower(file.Hashes.SHA256), "civitai": civitai,
		"studio": map[string]any{"source": fmt.Sprintf("https://civitai.com/models/%d?modelVersionId=%d", v.ModelID, v.ID)},
	}
	if len(v.Images) > 0 {
		metadata["preview_url"] = v.Images[0].URL
	}
	raw, _ := json.Marshal(metadata)
	return raw
}
