package loras

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/browse"
	"github.com/maxexcloo/studio/internal/plugins/civitai/madewith"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type installation struct {
	Version int64 `json:"-" path:"id" label:"Civitai version"`
	// Replaces is the LoRA record the version updates.
	Replaces string `json:"-" query:"replaces"`
}

// Install downloads a LoRA version's model file into Radiance's lora-dir, checked against the
// SHA-256 Civitai publishes; with replaces, as the update of the LoRA record named. Radiance serves converted models, so checkpoints aren't installed.
func (s *Service) Install(ctx context.Context, a accounts.Account, in installation) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	v, err := s.browse.LoadVersion(ctx, a, in.Version)
	if err != nil {
		return agent.Download{}, err
	}
	if !madewith.IsLora(v.Model.Type) {
		return agent.Download{}, plugin.ToolError{Message: "Studio installs LoRAs from Civitai"}
	}
	if browse.Early(v.ModelVersion) {
		return agent.Download{}, plugin.Refuse(422, "This version is in early access on Civitai")
	}
	file := browse.Weights(v.ModelVersion)
	if file == nil || file.DownloadURL == "" {
		return agent.Download{}, plugin.Refuse(404, "Civitai lists no file for this version")
	}
	if !browse.IsSafetensors(file) {
		return agent.Download{}, plugin.Refuse(422, "This version has no safetensors file to install")
	}
	if file.PickleScan == "Danger" || file.VirusScan == "Danger" {
		return agent.Download{}, plugin.Refuse(422, "Civitai's scan flagged this file, so Studio won't install it")
	}
	details, name := s.loraMetadata(ctx, v, file), browse.LoraFile(v.Model.Name, v.ModelVersion)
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

// InstallLink installs what a Civitai link names, for Library's one way in: a version by its
// download or version link (/api/download/models/{version}, /model-versions/{version}) or a model
// page's ?modelVersionId=, else a model page's newest version.
func (s *Service) InstallLink(ctx context.Context, a accounts.Account, link *url.URL) (agent.Download, error) {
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
		if !browse.PositiveID(model) {
			return agent.Download{}, plugin.ToolError{Message: "Give a Civitai model link"}
		}
		if err := s.site.Get(ctx, "/models/"+model, &detail); err != nil {
			return agent.Download{}, site.Unread(err, "Civitai model not found", "Could not load the Civitai model")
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
	return s.Install(ctx, a, installation{Version: id})
}
