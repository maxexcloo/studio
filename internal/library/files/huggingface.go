package files

import (
	"context"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/fleet"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// hubRepo is a Hugging Face repository a search found: what it is called, its licence, the base
// models it names and how many people downloaded it.
type hubRepo struct {
	Repo      string   `json:"repo"`
	Link      string   `json:"link"`
	Licence   string   `json:"licence,omitempty"`
	Bases     []string `json:"bases,omitempty"`
	Downloads int      `json:"downloads"`
	Gated     bool     `json:"gated,omitempty"`
	// Picture is the first picture the repository holds, often a sample of what it makes.
	Picture string `json:"picture,omitempty"`
}

// hubFile is a file of weights in a repository with its download link; Refused says why Radiance
// can't load it, before anyone downloads it.
type hubFile struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Link    string `json:"link"`
	Refused string `json:"refused,omitempty"`
	// Cards is how many of Radiance's cards a model file needs loaded, where Radiance reports them;
	// more than it has means it can't load.
	Cards int `json:"cards,omitempty"`
}

type hubSibling struct {
	Name string `json:"rfilename"`
}

type hubSearch struct {
	Repos []hubRepo `json:"repos"`
}

type hubFiles struct {
	Files []hubFile `json:"files"`
}

// loadable are the formats Radiance loads; refused are other formats weights come in.
var (
	loadable = []string{".safetensors", ".gguf", ".rad"}
	refused  = []string{".ckpt", ".pt", ".pth", ".bin", ".onnx"}
)

type hubQuery struct {
	Query string `json:"-" query:"q"`
	Kind  string `json:"-" query:"kind"`
}

// SearchHub finds Hugging Face repositories holding weights, LoRAs by their tag, most downloaded
// first.
func (s *Service) SearchHub(ctx context.Context, a accounts.Account, in hubQuery) (hubSearch, error) {
	if err := s.MayManageFiles(a); err != nil {
		return hubSearch{}, err
	}
	out := hubSearch{Repos: []hubRepo{}}
	q := strings.TrimSpace(in.Query)
	if q == "" {
		return out, nil
	}
	query := url.Values{"search": {q}, "sort": {"downloads"}, "limit": {"12"}, "full": {"true"}}
	if in.Kind == "lora" {
		query.Set("filter", "lora")
	}
	var found []struct {
		ID        string       `json:"id"`
		Tags      []string     `json:"tags"`
		Downloads int          `json:"downloads"`
		Gated     any          `json:"gated"`
		Siblings  []hubSibling `json:"siblings"`
	}
	if err := s.hub.JSON(ctx, http.MethodGet, "/api/models?"+query.Encode(), nil, &found); err != nil {
		return hubSearch{}, plugin.Refuse(http.StatusBadGateway, "Hugging Face didn't answer the search. Try again shortly")
	}
	for _, m := range found {
		// A repository of weights Radiance can't load still shows, to say why before a download.
		if !slices.ContainsFunc(m.Siblings, func(s hubSibling) bool {
			ext := strings.ToLower(path.Ext(s.Name))
			return slices.Contains(loadable, ext) || slices.Contains(refused, ext)
		}) {
			continue
		}
		repo := hubRepo{Repo: m.ID, Link: "https://huggingface.co/" + m.ID, Downloads: m.Downloads, Gated: m.Gated != nil && m.Gated != false}
		for _, f := range m.Siblings {
			if slices.Contains([]string{".jpg", ".jpeg", ".png", ".webp"}, strings.ToLower(path.Ext(f.Name))) {
				repo.Picture = hubLink(m.ID, f.Name)
				break
			}
		}
		for _, tag := range m.Tags {
			if licence, ok := strings.CutPrefix(tag, "license:"); ok {
				repo.Licence = licence
			} else if base, ok := strings.CutPrefix(tag, "base_model:"); ok && !strings.Contains(base, ":") {
				repo.Bases = append(repo.Bases, base)
			}
		}
		out.Repos = append(out.Repos, repo)
	}
	return out, nil
}

type hubRepoQuery struct {
	Repo string `json:"-" query:"repo"`
	Kind string `json:"-" query:"kind"`
}

// HubFiles lists the files of weights in a repository with their sizes, those Radiance can't
// load saying why.
func (s *Service) HubFiles(ctx context.Context, a accounts.Account, in hubRepoQuery) (hubFiles, error) {
	if err := s.MayManageFiles(a); err != nil {
		return hubFiles{}, err
	}
	owner, name, ok := strings.Cut(in.Repo, "/")
	if !ok || owner == "" || name == "" || strings.Contains(name, "/") ||
		owner == "." || owner == ".." || name == "." || name == ".." {
		return hubFiles{}, plugin.ToolError{Message: "Name a Hugging Face repository as owner/name"}
	}
	var tree []struct {
		Type string `json:"type"`
		Path string `json:"path"`
		Size int64  `json:"size"`
	}
	if err := s.hub.JSON(ctx, http.MethodGet, "/api/models/"+url.PathEscape(owner)+"/"+url.PathEscape(name)+"/tree/main?recursive=true", nil, &tree); err != nil {
		return hubFiles{}, plugin.Refuse(http.StatusBadGateway, "Hugging Face didn't list that repository's files. Try again shortly")
	}
	// A model file's cards follow from what each holds, as Add to Radiance works them out.
	var card int64
	var cards int
	if in.Kind == "model" && s.Radiance != nil {
		if live, err := s.Radiance.FleetLoad(ctx); err == nil {
			card, cards = fleet.CardMemory(live), len(live.Cards)
		}
	}
	files := []hubFile{}
	for _, f := range tree {
		ext := strings.ToLower(path.Ext(f.Path))
		if f.Type != "file" || !slices.Contains(loadable, ext) && !slices.Contains(refused, ext) {
			continue
		}
		file := hubFile{Name: f.Path, Size: f.Size, Link: hubLink(in.Repo, f.Path)}
		if !slices.Contains(loadable, ext) {
			file.Refused = "Radiance loads .safetensors, .gguf and .rad files, not " + ext
		} else if card > 0 {
			file.Cards = int((int64(float64(f.Size)*fleet.Headroom) + card - 1) / card)
			if file.Cards > cards {
				file.Refused = "Too big for Radiance's " + fleet.Plural(cards, "card")
			}
		}
		files = append(files, file)
	}
	return hubFiles{Files: files}, nil
}

// hubLink is a repository file's download link.
func hubLink(repo, file string) string {
	return (&url.URL{Scheme: "https", Host: "huggingface.co", Path: repo + "/resolve/main/" + file}).String()
}
