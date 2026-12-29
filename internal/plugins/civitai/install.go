package civitai

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type installation struct {
	Version int64 `json:"-" path:"id" label:"Civitai version"`
	// Replaces is the LoRA record the version updates.
	Replaces string `json:"-" query:"replaces"`
}

// install downloads a LoRA version's model file into Radiance's lora-dir, checked against the
// SHA-256 Civitai publishes; with replaces, as the update of the LoRA record named. Radiance serves converted models, so checkpoints aren't installed.
func (s *service) install(ctx context.Context, a store.Account, in installation) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	v, err := s.loadVersion(ctx, a, in.Version)
	if err != nil {
		return agent.Download{}, err
	}
	if !isLora(v.Model.Type) {
		return agent.Download{}, plugin.ToolError{Message: "Studio installs LoRAs from Civitai"}
	}
	if early(v.modelVersion) {
		return agent.Download{}, plugin.Refuse(422, "This version is in early access on Civitai")
	}
	file := weights(v.modelVersion)
	if file == nil || file.DownloadURL == "" {
		return agent.Download{}, plugin.Refuse(404, "Civitai lists no file for this version")
	}
	if !isSafetensors(file) {
		return agent.Download{}, plugin.Refuse(422, "This version has no safetensors file to install")
	}
	if file.PickleScan == "Danger" || file.VirusScan == "Danger" {
		return agent.Download{}, plugin.Refuse(422, "Civitai's scan flagged this file, so Studio won't install it")
	}
	details, name := s.loraMetadata(ctx, v, file), loraFile(v.Model.Name, v.modelVersion)
	// An update names the record it replaces, which the Library moves to this file once it lands.
	// Versions that share a file name can't sit side by side, so the new one takes its hash too.
	if in.Replaces != "" {
		details["studio"].(map[string]any)["replaces"] = in.Replaces
		if stem := strings.TrimSuffix(name, ".safetensors"); stem == in.Replaces && len(file.Hashes.SHA256) >= 8 {
			name = stem + "-" + strings.ToLower(file.Hashes.SHA256[:8]) + ".safetensors"
		}
	}
	metadata, _ := json.Marshal(details)
	d, err := s.Library().Download(ctx, agent.Request{URL: file.DownloadURL, Directory: "loras",
		Name: name, SHA256: file.Hashes.SHA256, Metadata: metadata})
	return d, plugin.DownloadError(err)
}

// installLink installs what a Civitai link names, for Library's one way in: a version by its
// download or version link (/api/download/models/{version}, /model-versions/{version}) or a model
// page's ?modelVersionId=, else a model page's newest version.
func (s *service) installLink(ctx context.Context, a store.Account, link *url.URL) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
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
			return agent.Download{}, plugin.ToolError{Message: "Give a Civitai model link"}
		}
		if err := s.get(ctx, "/models/"+model, &detail); err != nil {
			return agent.Download{}, unread(err, "Civitai model not found", "Could not load the Civitai model")
		}
		if len(detail.ModelVersions) == 0 {
			return agent.Download{}, plugin.Refuse(404, "Civitai model not found")
		}
		version = strconv.FormatInt(detail.ModelVersions[0].ID, 10)
	}
	id, err := strconv.ParseInt(version, 10, 64)
	if err != nil || id < 1 {
		return agent.Download{}, plugin.ToolError{Message: "Give a Civitai model link"}
	}
	return s.install(ctx, a, installation{Version: id})
}
