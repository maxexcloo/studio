// Package promptideas answers a request for prompt ideas: whether the person may use the model they chose, and
// what their draft's model and guide ask of a prompt. internal/llm/ideas has the ideas written, by writer's call.
package promptideas

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
)

// Service answers requests for prompt ideas.
type Service struct {
	plugin.Services
	writer *writer.Service
}

func New(deps plugin.Services, writer *writer.Service) *Service {
	return &Service{Services: deps, writer: writer}
}

var errProvider = plugin.Refuse(http.StatusBadGateway, "Radiance could not analyse your preferences")

type promptIdea struct {
	Label  string `json:"label"`
	Brief  string `json:"brief,omitempty"`
	Prompt string `json:"prompt"`
	// Steps are those from the idea to its prompt, for Prompt History.
	Steps provenance.PromptHistory `json:"steps,omitempty"`
}

// draftKind is what the draft's generation model makes, image or video, or "" when it names
// neither; reads says whether writer, when a local chat model, reads images.
func (s *Service) draftKind(ctx context.Context, a accounts.Account, generation, writer string) (kind string, reads bool, err error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", false, err
	}
	c, _, err := modelrecords.Generation(ctx, s.Store, s.Cloud, models, generation)
	for _, m := range models {
		if m.ID == writer {
			reads = m.Capabilities.ImageInput
		}
	}
	return c.Kind, reads, err
}

type promptsForm struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt,omitempty"`
	// GenerationModel, LoRAs and ReferenceIDs are the draft's, which the ideas are written for.
	GenerationModel string   `json:"generationModel,omitempty"`
	LoRAs           []string `json:"loras,omitempty"`
	ReferenceIDs    []int64  `json:"referenceIds,omitempty"`
	Offered         []string `json:"offered,omitempty"`
}

type promptIdeas struct {
	Ideas []promptIdea `json:"ideas"`
}

// Write has the model a person chose write four prompt ideas, from their taste and the draft they have open, and
// refuses one they may not use.
func (s *Service) Write(ctx context.Context, a accounts.Account, in promptsForm) (promptIdeas, error) {
	if in.Model == "" || len(in.Prompt) > 4000 {
		return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model and keep the optional prompt under 4,000 bytes"}
	}
	if !a.Access.Features["promptAssistant"] {
		return promptIdeas{}, accounts.FeatureError("promptAssistant")
	}
	ctx = asking.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	ctx = choosing.WithAccount(ctx, a)
	var preset *asking.Preset
	if settings.IsPreset(in.Model) {
		p, err := s.Store.Settings.Preset(ctx, a, in.Model)
		if errors.Is(err, settings.ErrPreset) {
			return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
		}
		if err != nil {
			return promptIdeas{}, err
		}
		preset = &asking.Preset{ID: in.Model, ChatPreset: p}
		in.Model = p.Model
	}
	cloud := modelnames.IsCloud(in.Model)
	reads := false
	if cloud {
		if s.Cloud == nil || s.Cloud.Chat == nil || !a.Access.Features["cloudModels"] {
			return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
		}
		if !a.Access.Features["uncensoredModels"] {
			restricted, err := s.Store.Models.RestrictedModel(ctx, in.Model)
			if err != nil {
				return promptIdeas{}, err
			}
			if restricted {
				return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
			}
		}
		if s.Cloud.Models != nil {
			listed, err := s.Cloud.Models(ctx)
			if err != nil {
				return promptIdeas{}, errProvider
			}
			i := slices.IndexFunc(listed, func(m radiance.Model) bool { return m.ID == in.Model && m.Capabilities.Chat })
			if i < 0 {
				return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
			}
			reads = listed[i].Capabilities.ImageInput
		}
	} else if err := s.Store.Accounts.CheckModel(ctx, a, in.Model); err != nil {
		return promptIdeas{}, err
	}
	references := in.ReferenceIDs[:min(capability.MaxReferences, len(in.ReferenceIDs))]
	kind := ""
	if in.GenerationModel != "" || len(references) > 0 && !cloud {
		var local bool
		var err error
		if kind, local, err = s.draftKind(ctx, a, in.GenerationModel, in.Model); err != nil {
			return promptIdeas{}, err
		}
		reads = reads || local
	}
	brief, err := s.IdeasBrief(ctx, a, "suggestions", kind, in.Prompt)
	if err != nil {
		return promptIdeas{}, err
	}
	brief.Request, brief.Beside = in.Prompt, in.Offered
	brief.Goal = writer.Goal(in.Prompt, len(references))
	guide, err := s.ideasGuide(ctx, a, &brief, in.GenerationModel, in.LoRAs, len(references) > 0)
	if err != nil {
		return promptIdeas{}, err
	}
	if reads {
		if brief.Images, err = s.ImageURLs(ctx, a.ID, references); err != nil {
			return promptIdeas{}, err
		}
	}
	chosen := choosing.Chosen{Writers: tools.Texts(s.Services), Account: a, Model: in.Model, Preset: preset}
	if cloud {
		chosen.ByCloud = s.Cloud.Chat
	}
	made, _, err := s.Compiler(chosen.Ask, false).Compile(ctx, brief, 4, guide)
	if err != nil {
		slog.Warn("Studio could not write prompt ideas", "account", a.ID, "error", err)
		return promptIdeas{}, errProvider
	}
	out := promptIdeas{Ideas: []promptIdea{}}
	for _, idea := range made {
		out.Ideas = append(out.Ideas, promptIdea{Label: cmp.Or(idea.Title, wording.Line(idea.Idea, 40)), Brief: idea.Brief, Prompt: idea.Prompt, Steps: idea.Steps})
	}
	return out, nil
}

// ideasGuide adds what the Library says of the draft's generation model and LoRAs to a brief, and returns its
// prompting guide's name and version. A draft with pictures doesn't say what each is for.
func (s *Service) ideasGuide(ctx context.Context, a accounts.Account, b *ideas.Brief, model string, loras []string, pictures bool) (string, error) {
	about, err := libraryloras.About(ctx, s.Store, a, loras)
	if err != nil {
		return "", err
	}
	b.About = target.LoRASelection(about, nil)
	if model == "" {
		return "", nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", err
	}
	kin := radiance.Kin(models, model)
	guides, err := libraryguides.Texts(ctx, s.Store, a, kin)
	if err != nil {
		return "", err
	}
	strengths, err := modelrecords.Strengths(ctx, s.Store, a, model)
	if err != nil {
		return "", err
	}
	run := target.GuideRun{Kind: b.Kind}
	if pictures {
		run = target.GuideRun{}
	}
	b.Model, b.About, b.Guide = model, prompts.Lines(b.About, target.Strengths(model, strengths)), target.GuideIn(model, guides, run)
	prompting, err := s.Store.Models.Prompting(ctx, kin)
	if err != nil {
		return "", err
	}
	if b.Kind == "video" && motion.Structured(prompting) {
		b.Check = ideas.Checks(b.Unwanted, func(prompt string) string { return motion.FormProblem(prompt, prompting) })
	}
	return libraryguides.Name(ctx, s.Store, a, kin)
}
