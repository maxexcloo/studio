package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// IdeasBy comes up with ideas (package ideas) with the text model id, Studio's own choice when "".
func (s *Service) IdeasBy(ctx context.Context, a accounts.Account, id string) ideas.Compiler {
	return s.Compiler(s.Texts().Asking(ctx, a, id), false)
}

// ideasFor adds what the Library says of the generation model and its LoRAs to a brief: what the model
// does best and its prompting guide for run, whose name and version it returns for Prompt History. The
// brief's own check comes first, then the form a video model takes its prompts in.
func (s *Service) ideasFor(ctx context.Context, a accounts.Account, b *ideas.Brief, models []radiance.Model, model string, loras []string, run target.GuideRun) (guide string, err error) {
	b.Model = model
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, model))
	if err != nil {
		return "", err
	}
	if b.Kind == "video" && motion.Structured(prompting) {
		b.Check = ideas.Checks(b.Check, b.Unwanted, func(prompt string) string { return motion.FormProblem(prompt, prompting) })
	}
	about, err := libraryloras.About(ctx, s.Store, a, loras)
	if err != nil || model == "" {
		b.About = target.LoRASelection(about, nil)
		return "", err
	}
	strengths, err := modelrecords.Strengths(ctx, s.Store, a, model)
	if err != nil {
		return "", err
	}
	b.About = prompts.Lines(target.LoRASelection(about, nil), target.Strengths(model, strengths))
	guides, err := s.Guides(ctx, a, models, model)
	if err != nil {
		return "", err
	}
	b.Guide = target.GuideIn(model, guides, run)
	return libraryguides.Name(ctx, s.Store, a, radiance.Kin(models, model))
}

// spread keeps the n ideas of a menu that differ most from one another, from what its item's menus
// lately offered and from the account's recent work (ideas.Compiler.Select).
func (s *Service) spread(ctx context.Context, a accounts.Account, area, kind, prompt string, list, offered []NextStep, n int, background bool) ([]NextStep, error) {
	if len(list) <= n {
		return list, nil
	}
	brief, err := s.IdeasBrief(ctx, a, area, kind, prompt)
	if err != nil {
		return nil, err
	}
	brief.Request = prompt
	words := func(step NextStep) string { return strings.TrimSpace(step.Label + ". " + step.Request) }
	for _, step := range offered {
		brief.Beside = append(brief.Beside, words(step))
	}
	texts := make([]string, len(list))
	for i, step := range list {
		texts[i] = words(step)
	}
	// A menu has no Prompt History of its own, so what was lost in choosing is only logged there.
	picked, _, lost := s.Compiler(nil, background).Select(ctx, brief, texts, n)
	if lost != "" {
		slog.Info("A menu's ideas were chosen by words", "account", a.ID, "why", lost)
	}
	out := make([]NextStep, len(picked))
	for i, at := range picked {
		out[i] = list[at]
	}
	return out, nil
}

// maxIdeas is the most ideas the ideas tool returns.
const maxIdeas = 12

// ideasTool has the whole pipeline (ideas.Compiler.Compile) come up with prompts for Chat or an MCP
// client, as the composer's Suggest Prompts does.
func (s *Service) ideasTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Model           string   `json:"model"`
		Prompt          string   `json:"prompt"`
		Count           int      `json:"count"`
		Kind            string   `json:"kind"`
		GenerationModel string   `json:"generation_model"`
		References      []int64  `json:"references"`
		LoRAs           []string `json:"loras"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Count < 0 || args.Count > maxIdeas || len(args.Prompt) > 4000 || len(args.References) > capability.MaxReferences || !slices.Contains([]string{"", "image", "video"}, args.Kind) {
		return nil, plugin.ErrToolArguments
	}
	if !a.Access.Features["promptAssistant"] {
		return Refused(nil, accounts.FeatureError("promptAssistant"))
	}
	model, err := s.Texts().TextModel(ctx, a, args.Model)
	if err != nil {
		return Refused(nil, err)
	}
	ctx = asking.WithUncensored(s.Texts().Naming(ctx, a, model), a.Access.Features["uncensoredModels"])
	kind, models := cmp.Or(args.Kind, "image"), s.known(ctx, a)
	if args.GenerationModel != "" {
		c, err := s.Generation(ctx, models, args.GenerationModel)
		if err != nil {
			return Refused(nil, err)
		}
		kind = c.Kind
	}
	brief, err := s.IdeasBrief(ctx, a, "suggestions", kind, args.Prompt)
	if err != nil {
		return nil, err
	}
	brief.Request = strings.TrimSpace(args.Prompt)
	loras, err := s.namedLoRAs(ctx, a, args.GenerationModel, args.LoRAs)
	if err != nil {
		return Refused(nil, err)
	}
	run := target.GuideRun{Kind: kind}
	if len(args.References) > 0 {
		// The ideas start from the pictures, which the run may or may not be given.
		run = target.GuideRun{}
	}
	guide, err := s.ideasFor(ctx, a, &brief, models, args.GenerationModel, loras, run)
	if err != nil {
		return nil, err
	}
	if len(args.References) > 0 {
		writer, err := s.Texts().Ready(ctx, a, model)
		if err != nil {
			return Refused(nil, err)
		}
		brief.Goal = "The ideas start from the attached pictures."
		if !writer.Capabilities.ImageInput {
			return Refused(nil, plugin.ToolError{Message: "This text model can't see pictures; choose one that can, or leave references out"})
		}
		if brief.Images, err = s.ImageURLs(ctx, a.ID, args.References); err != nil {
			return nil, err
		}
	}
	made, plan, err := s.IdeasBy(ctx, a, model).Compile(ctx, brief, cmp.Or(args.Count, 4), guide)
	if err != nil {
		return Refused(nil, err)
	}
	type idea struct {
		Label  string `json:"label"`
		Idea   string `json:"idea"`
		Prompt string `json:"prompt"`
	}
	out := struct {
		Ideas  []idea `json:"ideas"`
		Chosen string `json:"chosen,omitempty"`
		Writer string `json:"writer,omitempty"`
		Guide  string `json:"guide,omitempty"`
	}{Chosen: plan.Detail(), Writer: plan.Writer, Guide: guide}
	for _, made := range made {
		out.Ideas = append(out.Ideas, idea{made.Title, made.Idea, made.Prompt})
	}
	return out, nil
}
