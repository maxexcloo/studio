package library

import (
	"bytes"
	"encoding/json"
	"io"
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
}

// install is Library's one way in for a model or LoRA, for the Library's screens, Chat, MCP and
// other plugins alike: a Civitai page or download link through the Civitai plugin, which reads its
// metadata and checksum; any other HTTPS file link, such as a Hugging Face file's, into the folder
// its kind names. A LoRA that lands is recorded Not Reviewed and filled in from its file; a model
// joins Radiance, Not Reviewed too, if Radiance can serve it.
func (l library) install(w http.ResponseWriter, r *http.Request, a store.Account) {
	var form installForm
	if !l.Downloads(w, a) || !plugin.Decode(w, r, &form) {
		return
	}
	link, err := url.Parse(strings.TrimSpace(form.Link))
	if err != nil || link.Scheme != "https" || link.Host == "" || len(form.Link) > MaxLink {
		plugin.Problem(w, 400, "Give an HTTPS link to a model or LoRA")
		return
	}
	if host := strings.TrimPrefix(strings.ToLower(link.Hostname()), "www."); host == "civitai.com" || host == "civitai.green" || host == "civitai.red" {
		if l.Installs == nil || l.Installs.Civitai == nil {
			plugin.Problem(w, 422, "Turn on the Civitai plugin to install from Civitai")
			return
		}
		body, _ := json.Marshal(map[string]string{"link": link.String()})
		forwarded := r.Clone(r.Context())
		forwarded.Body = io.NopCloser(bytes.NewReader(body))
		l.Installs.Civitai(w, forwarded, a)
		return
	}
	directory := map[string]string{"lora": "loras", "model": "models"}[form.Kind]
	if directory == "" {
		plugin.Problem(w, 400, "Say whether it is a LoRA or a model")
		return
	}
	// A Hugging Face page link names the same file as its download link.
	if strings.EqualFold(link.Hostname(), "huggingface.co") {
		link.Path = strings.Replace(link.Path, "/blob/", "/resolve/", 1)
	}
	name := ""
	if path.Ext(link.Path) != "" {
		name = path.Base(link.Path)
	}
	d, err := l.download(r.Context(), agent.Request{URL: link.String(), Directory: directory, Name: name})
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	plugin.JSON(w, 202, d)
}
