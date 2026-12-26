package civitai

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// install downloads a LoRA version's model file into Radiance's lora-dir, checked against the
// SHA-256 Civitai publishes; with replaces, as the update of the LoRA record named. Radiance serves converted models, so checkpoints aren't installed.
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
		plugin.Problem(w, 422, "This version is in early access on Civitai")
		return
	}
	file := weights(v.modelVersion)
	if file == nil || file.DownloadURL == "" {
		plugin.Problem(w, 404, "Civitai lists no file for this version")
		return
	}
	if !isSafetensors(file) {
		plugin.Problem(w, 422, "This version has no safetensors file to install")
		return
	}
	if file.PickleScan == "Danger" || file.VirusScan == "Danger" {
		plugin.Problem(w, 422, "Civitai's scan flagged this file, so Studio won't install it")
		return
	}
	details, name := s.loraMetadata(r.Context(), v, file), loraFile(v.Model.Name, v.modelVersion)
	// An update names the record it replaces, which the Library moves to this file once it lands.
	// Versions that share a file name can't sit side by side, so the new one takes its hash too.
	if replaces := r.URL.Query().Get("replaces"); replaces != "" {
		details["studio"].(map[string]any)["replaces"] = replaces
		if stem := strings.TrimSuffix(name, ".safetensors"); stem == replaces && len(file.Hashes.SHA256) >= 8 {
			name = stem + "-" + strings.ToLower(file.Hashes.SHA256[:8]) + ".safetensors"
		}
	}
	metadata, _ := json.Marshal(details)
	d, err := s.Library.Download(r.Context(), agent.Request{URL: file.DownloadURL, Directory: "loras",
		Name: name, SHA256: file.Hashes.SHA256, Metadata: metadata})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}

// installLink installs what a Civitai link names, for Library's one way in: a version by its
// download or version link (/api/download/models/{version}, /model-versions/{version}) or a model
// page's ?modelVersionId=, else a model page's newest version.
func (s *service) installLink(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !s.Downloads(w, a) {
		return
	}
	var form struct {
		Link string `json:"link"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	link, err := url.Parse(form.Link)
	if err != nil {
		plugin.Problem(w, 400, "Give a Civitai model link")
		return
	}
	version := link.Query().Get("modelVersionId")
	for _, prefix := range []string{"/api/download/models/", "/model-versions/"} {
		if id, ok := strings.CutPrefix(link.Path, prefix); ok {
			version, _, _ = strings.Cut(id, "/")
		}
	}
	if model, ok := strings.CutPrefix(link.Path, "/models/"); ok && version == "" {
		var detail struct {
			ModelVersions []struct {
				ID int64 `json:"id"`
			} `json:"modelVersions"`
		}
		model, _, _ = strings.Cut(model, "/")
		if !positiveID(model) {
			plugin.Problem(w, 400, "Give a Civitai model link")
			return
		}
		if err := s.get(r.Context(), "/models/"+model, &detail); err != nil {
			if notFound(err) {
				plugin.Problem(w, 404, "Civitai model not found")
			} else {
				failed(w, err, "Could not load the Civitai model")
			}
			return
		}
		if len(detail.ModelVersions) == 0 {
			plugin.Problem(w, 404, "Civitai model not found")
			return
		}
		version = strconv.FormatInt(detail.ModelVersions[0].ID, 10)
	}
	if !positiveID(version) {
		plugin.Problem(w, 400, "Give a Civitai model link")
		return
	}
	r.SetPathValue("id", version)
	s.install(w, r, a)
}
