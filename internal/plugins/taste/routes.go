package taste

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

var errProvider = plugin.Refuse(http.StatusBadGateway, "Radiance could not analyse your preferences")

// learnt is what Studio learnt from an account's ratings and creations, less what its preferences
// already say.
type learnt struct {
	Liked    []trait `json:"liked"`
	Disliked []trait `json:"disliked"`
	Samples  int     `json:"samples"`
	// Creations counts the unrated results the person made that teach too.
	Creations int `json:"creations"`
	// Lost is why the work isn't grouped into themes, or what of that fell back, "" when it all is.
	Lost string `json:"lost,omitempty"`
}

// explanation is cached per account until Taste's observed events say its inputs changed.
func (s *service) explanation(ctx context.Context, account int64) (learnt, error) {
	s.mu.Lock()
	out, ok := s.learnt[account]
	changes := s.changes
	s.mu.Unlock()
	if ok {
		return out, nil
	}
	samples, p, err := s.samples(ctx, account)
	if err != nil {
		return learnt{}, err
	}
	liked, disliked, lost, err := s.learned(ctx, account, samples, p, traitLimits)
	if err != nil {
		return learnt{}, err
	}
	open := func(t trait) bool { return owned(p, t) }
	// A result can be both starred and rated in Dream; it counts once.
	rated, made := map[int64]bool{}, 0
	for _, item := range samples {
		if item.made {
			made++
		} else {
			rated[item.id] = true
		}
	}
	out = learnt{slices.DeleteFunc(liked, open), slices.DeleteFunc(disliked, open), len(rated), made, lost}
	for _, side := range [][]trait{out.Liked, out.Disliked} {
		for i, t := range side {
			if t.Kind == "models" {
				side[i].ModelName = radiance.NameOfModel(ctx, s.Store, t.Name)
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// A change while this ran may have made it stale.
	if s.changes == changes {
		s.learnt[account] = out
	}
	return out, nil
}

// stale drops account's cached explanation.
func (s *service) stale(account int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.learnt, account)
	s.changes++
}

type promptIdea struct {
	Label  string `json:"label"`
	Brief  string `json:"brief,omitempty"`
	Prompt string `json:"prompt"`
	// Steps are those from the idea to its prompt, for Prompt History.
	Steps provenance.PromptHistory `json:"steps,omitempty"`
}

// draftKind is what the draft's generation model makes, image or video, or "" when it names
// neither; reads says whether writer, when a local chat model, reads images.
func (s *service) draftKind(ctx context.Context, a accounts.Account, generation, writer string) (kind string, reads bool, err error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", false, err
	}
	c, _, err := library.Generation(ctx, s.Store, s.Cloud, models, generation)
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
	// GenerationModel and ReferenceIDs are the draft's, which the ideas are written for.
	GenerationModel string   `json:"generationModel,omitempty"`
	ReferenceIDs    []int64  `json:"referenceIds,omitempty"`
	Offered         []string `json:"offered,omitempty"`
}

type promptIdeas struct {
	Ideas []promptIdea `json:"ideas"`
}

func (s *service) prompts(ctx context.Context, a accounts.Account, in promptsForm) (promptIdeas, error) {
	if in.Model == "" || len(in.Prompt) > 4000 {
		return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model and keep the optional prompt under 4,000 bytes"}
	}
	if !a.Access.Features["promptAssistant"] {
		return promptIdeas{}, accounts.FeatureError("promptAssistant")
	}
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	ctx = radiance.WithAccount(ctx, a)
	var preset *radiance.Preset
	if settings.IsPreset(in.Model) {
		p, err := s.Store.Settings.Preset(ctx, a, in.Model)
		if errors.Is(err, settings.ErrPreset) {
			return promptIdeas{}, plugin.ToolError{Message: "Choose an available text model"}
		}
		if err != nil {
			return promptIdeas{}, err
		}
		preset = &radiance.Preset{ID: in.Model, ChatPreset: p}
		in.Model = p.Model
	}
	cloud := radiance.CloudModel(in.Model)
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
	if in.Prompt != "" {
		brief.Goal = "The request is a starting prompt: each idea keeps its subject and intent and takes it a way of its own."
	}
	if len(references) > 0 {
		brief.Goal += fmt.Sprintf(" The generation also uses %d reference image(s), attached when you can see images: build every idea around them, and a prompt may refer to them as reference image 1 and so on.", len(references))
	}
	guide, err := s.ideasGuide(ctx, a, &brief, in.GenerationModel)
	if err != nil {
		return promptIdeas{}, err
	}
	if reads {
		if brief.Images, err = s.ImageURLs(ctx, a.ID, references); err != nil {
			return promptIdeas{}, err
		}
	}
	// asPreset has call answer as the preset sets it up, then its fallback, which goes without the
	// references where it can't read them.
	asPreset := func(ctx context.Context, messages []radiance.ChatMessage, call func(context.Context) (string, error)) (string, error) {
		reply, err := s.Assistant.Try(ctx, preset, messages, call)
		if preset == nil || len(messages[1].Images) == 0 || err == nil && !radiance.Declined(reply, nil) {
			return reply, err
		}
		blind := slices.Clone(messages)
		blind[1].Images = nil
		if other, ok := s.Assistant.Fallback(ctx, preset, blind, err); ok {
			return other, nil
		}
		return reply, err
	}
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if cloud {
			reply, err := asPreset(ctx, messages, func(ctx context.Context) (string, error) {
				return s.Cloud.Chat(ctx, in.Model, messages)
			})
			if !s.OwnWriterOut(ctx, a, in.Model, err) {
				return reply, err
			}
			models, _ := s.Radiance.Catalogue(ctx, s.Store, a)
			return s.assistantReply(ctx, models, messages)
		}
		// A local model answers without reasoning first and in a JSON object where its card offers
		// them; one the catalogue can't list now answers as it is. The cloud answers for one that
		// isn't loaded, unless it is out.
		models, _ := s.Radiance.Catalogue(ctx, s.Store, a)
		m := radiance.ModelNamed(models, in.Model)
		local := func(limit time.Duration, leave bool) (string, error) {
			return asPreset(ctx, messages, func(ctx context.Context) (string, error) {
				reply, err := radiance.Begin(radiance.Fit(ctx, m), m, limit, leave, func(ctx context.Context) (radiance.ChatMessage, error) {
					return s.Radiance.Chat(ctx, m.ID, messages, nil, nil)
				})
				return reply.Content, err
			})
		}
		if a.Access.Features["cloudModels"] && !s.Assistant.CloudOut(ctx) {
			reply, err := local(radiance.LocalWait, true)
			if err == nil || ctx.Err() != nil || radiance.Declined("", err) {
				return reply, err
			}
			if reply, err = s.assistantReply(ctx, models, messages); err == nil || !s.Assistant.CloudOut(ctx) {
				return reply, err
			}
		}
		return local(radiance.LoadLimit, false)
	}
	made, _, err := s.Compiler(ask, false).Compile(ctx, brief, 4, guide)
	if err != nil {
		slog.Warn("Studio could not write prompt ideas", "account", a.ID, "error", err)
		return promptIdeas{}, errProvider
	}
	out := promptIdeas{Ideas: []promptIdea{}}
	for _, idea := range made {
		out.Ideas = append(out.Ideas, promptIdea{Label: cmp.Or(idea.Title, radiance.Line(idea.Idea, 40)), Brief: idea.Brief, Prompt: idea.Prompt, Steps: idea.Steps})
	}
	return out, nil
}

// ideasGuide adds what the Library says of the draft's generation model to a brief, and returns its
// prompting guide's name and version.
func (s *service) ideasGuide(ctx context.Context, a accounts.Account, b *ideas.Brief, model string) (string, error) {
	if model == "" {
		return "", nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return "", err
	}
	kin := radiance.Kin(models, model)
	guides, err := library.GuideTexts(ctx, s.Store, a, kin)
	if err != nil {
		return "", err
	}
	strengths, err := library.Strengths(ctx, s.Store, a, model)
	if err != nil {
		return "", err
	}
	b.Model, b.About, b.Guide = model, prompts.Strengths(model, strengths), prompts.GuideIn(model, guides, prompts.GuideRun{Kind: b.Kind})
	prompting, err := s.Store.Models.Prompting(ctx, kin)
	if err != nil {
		return "", err
	}
	if b.Kind == "video" && motion.Structured(prompting) {
		b.Check = ideas.Checks(b.Unwanted, func(prompt string) string { return motion.FormProblem(prompt, prompting) })
	}
	return library.GuideName(ctx, s.Store, a, kin)
}
