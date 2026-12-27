package library

import (
	"context"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// installForm is what install takes: a link, and the kind where the link can't say.
type installForm struct {
	Link string `json:"link"`
	// Kind is "lora" or "model", for a link that isn't Civitai's.
	Kind string `json:"kind,omitempty"`
	// ModelDir is the models folder a model goes into, the first when empty.
	ModelDir string `json:"modelDir,omitempty"`
}

// install is Library's one way in for a model or LoRA, for the Library's screens, Chat, MCP and
// other plugins alike: a Civitai page or download link through the Civitai plugin, which reads its
// metadata and checksum; any other HTTPS file link, such as a Hugging Face file's, into the folder
// its kind names. A LoRA that lands is recorded Not Reviewed and filled in from its file; a model
// joins Radiance, Not Reviewed too, if Radiance can serve it.
func (l library) install(ctx context.Context, a store.Account, in installForm) (agent.Download, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	link, err := url.Parse(strings.TrimSpace(in.Link))
	if err != nil || link.Scheme != "https" || link.Host == "" || len(in.Link) > MaxLink {
		return agent.Download{}, plugin.ToolError{Message: "Give an HTTPS link to a model or LoRA"}
	}
	if host := strings.TrimPrefix(strings.ToLower(link.Hostname()), "www."); host == "civitai.com" || host == "civitai.green" || host == "civitai.red" {
		if l.Installs == nil || l.Installs.Civitai == nil {
			return agent.Download{}, plugin.Refuse(http.StatusUnprocessableEntity, "Turn on the Civitai plugin to install from Civitai")
		}
		return l.Installs.Civitai(ctx, a, link)
	}
	directory := map[string]string{"lora": "loras", "model": "models"}[in.Kind]
	if directory == "" {
		return agent.Download{}, plugin.ToolError{Message: "Say whether it is a LoRA or a model"}
	}
	// A Hugging Face page link names the same file as its download link.
	if strings.EqualFold(link.Hostname(), "huggingface.co") {
		link.Path = strings.Replace(link.Path, "/blob/", "/resolve/", 1)
	}
	name := ""
	if path.Ext(link.Path) != "" {
		name = path.Base(link.Path)
	}
	d, err := l.download(ctx, agent.Request{URL: link.String(), Directory: directory, ModelDir: in.ModelDir, Name: name})
	return d, plugin.DownloadError(err)
}
