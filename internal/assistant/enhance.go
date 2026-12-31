package assistant

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A job's Enhance names the Improve Prompt style its prompt is rewritten with just before it
// runs; "off" sends the prompt as written, and settings.EnhanceGuides only adapts it to the model's guide.
const enhanceOff = settings.EnhanceOff

// tidyStyle is the lightest level, which adds nothing.
const tidyStyle = "improve:tidy"

// Negative prompts follow the level, rewritten in the same reply as the prompt: Tidy only cleans
// them up, any other style also extends them.
const (
	tidyNegative    = "Also tidy the negative prompt below (comma-separated unwanted traits): fix spelling, write in English, deduplicate, and add nothing."
	extendNegative  = "Also extend the negative prompt below: keep existing entries and add up to eight relevant traits to avoid, comma-separated in English (at most 50 words total), never naming anything the prompt asks for."
	adaptNegative   = "Also adapt the negative prompt below: keep every entry, change only its form to what the guide asks for, and add nothing."
	writtenNegative = "Also write a negative prompt: " + prompts.NegativeTraits + ", never naming anything the prompt asks for."
)

var negativeReply = prompts.JSON(`{"text": "<the rewritten prompt>", "negative": "<the negative prompt>"}`)

// enhanceMemo keeps each rewrite for the jobs admitted together, so a run's jobs, a comparison's
// sides and a retry all send the same prompt.
type enhanceMemo struct {
	mu      sync.Mutex
	written map[enhanceKey]enhancement
	// writing are the rewrites under way, each closed as it ends.
	writing map[enhanceKey]chan struct{}
}

// once is key's rewrite, which one caller writes while the others wait for it. A failed one is not
// kept, so the next caller writes it again.
func (m *enhanceMemo) once(ctx context.Context, key enhanceKey, write func() (enhancement, error)) (enhancement, error) {
	for {
		m.mu.Lock()
		if out, ok := m.written[key]; ok {
			m.mu.Unlock()
			return out, nil
		}
		under, busy := m.writing[key]
		if !busy {
			break
		}
		m.mu.Unlock()
		select {
		case <-under:
		case <-ctx.Done():
			return enhancement{}, ctx.Err()
		}
	}
	done := make(chan struct{})
	if m.writing == nil {
		m.writing = map[enhanceKey]chan struct{}{}
	}
	m.writing[key] = done
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.writing, key)
		m.mu.Unlock()
		close(done)
	}()
	out, err := write()
	if err != nil {
		return out, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.written == nil || len(m.written) > 500 {
		m.written = map[enhanceKey]enhancement{}
	}
	m.written[key] = out
	return out, nil
}

// enhanceKey is what a rewrite depends on. One that adapts to a guide has the guide in model's place,
// so models that share it share the rewrite. loras is what the writer is told of the LoRAs (loraGuides),
// never their names or strengths, so a comparison's sides share the rewrite unless that differs.
type enhanceKey struct {
	account, run                                         int64
	model, style, addOns, loras, aside, prompt, negative string
	// clip is what else a clip's prompt is written to (adapted); the zero one for any other rewrite.
	clip clipKey
}

// clipKey is how a clip's model takes its prompt, and the clip's length and the pictures it opens and ends on.
type clipKey struct {
	prompting        models.Prompting
	audio            bool
	seconds          float64
	opening, closing int64
}

type enhancement struct{ prompt, negative, model, guide string }

// PrepareEnhance settles a job's enhancement when it's admitted: the level and add-ons the job
// names, else, for a prompt a person typed in Studio, the account's, which drop a style that's gone
// or every add-on when the prompt assistant isn't allowed. Prompts from Chat, MCP or Dream are
// already written.
func (s *Service) PrepareEnhance(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) error {
	var prompt string
	_ = json.Unmarshal(params["prompt"], &prompt)
	style, chosen := job.Enhance, job.Enhance != ""
	addOns, chosenAddOns := job.EnhanceAddOns, job.EnhanceAddOns != nil
	job.Enhance, job.EnhanceAddOns = "", nil
	typed := job.Origin == "" || job.Origin == provenance.OriginComposer
	allowed := a.Access.Features["promptAssistant"]
	// Audio's text is spoken or sung as written.
	if strings.TrimSpace(prompt) == "" || job.Kind == "audio" {
		return nil
	}
	var preferences settings.Preferences
	follows := typed && allowed
	if (!chosen || !chosenAddOns) && follows {
		var err error
		if preferences, err = s.Store.Settings.Preferences(ctx, a.ID); err != nil {
			return err
		}
		if !chosen {
			style = cmp.Or(preferences.Enhance, settings.DefaultEnhance)
		}
		// Nobody asked for the default level, so a Studio with no text model runs without it.
		if !chosen && preferences.Enhance == "" {
			_, err := s.Texts().TextModel(ctx, a, "")
			if _, none := errors.AsType[plugin.ToolError](err); none {
				style = enhanceOff
			}
		}
	}
	if style == enhanceOff {
		style = ""
	}
	if (style != "" || slices.ContainsFunc(addOns, settings.AddOnWrites)) && !allowed {
		if chosen && style != "" || chosenAddOns {
			return accounts.FeatureError("promptAssistant")
		}
		return nil
	}
	if style != "" && style != settings.EnhanceGuides {
		if _, err := s.style(ctx, a, "improve", style); err != nil {
			if chosen || !errors.Is(err, templates.ErrUnknown) {
				return failures.FieldError{Field: "request.enhance", Err: err}
			}
			style = ""
		}
	}
	if !chosenAddOns && follows {
		addOns = preferences.AddOns(style)
	}
	// The work of a chat with Follow Guides off keeps to that when it runs, but for a call that asks
	// for the guide's form.
	if !chosenAddOns && !guides.Followed(ctx) && style != settings.EnhanceGuides {
		addOns = []string{settings.AddOnGuideNegative}
	}
	kept := []string{}
	for _, id := range addOns {
		if settings.AddOnWrites(id) && id != settings.AddOnNegative {
			if _, err := s.style(ctx, a, "improve", id); err != nil {
				if chosenAddOns || !errors.Is(err, templates.ErrUnknown) {
					return failures.FieldError{Field: "request.enhanceAddOns", Err: err}
				}
				continue
			}
		}
		if !slices.Contains(kept, id) {
			kept = append(kept, id)
		}
	}
	job.Enhance = style
	if addOns != nil {
		job.EnhanceAddOns = kept
	}
	return nil
}

// Styled is a chat's Enhance level and add-ons without styles that have gone or that the account may not
// use, which count as off. An account without the prompt assistant has nothing written, only guides followed.
func (s *Service) Styled(ctx context.Context, a accounts.Account, level string, addOns []string) (string, []string, error) {
	writes := a.Access.Features["promptAssistant"]
	known := func(id string) (bool, error) {
		if !writes {
			return false, nil
		}
		_, err := s.style(ctx, a, "improve", id)
		if errors.Is(err, templates.ErrUnknown) {
			return false, nil
		}
		return err == nil, err
	}
	kept := []string{}
	for _, id := range addOns {
		ok := !settings.AddOnWrites(id) || writes && id == settings.AddOnNegative
		if !ok {
			var err error
			if ok, err = known(id); err != nil {
				return "", nil, err
			}
		}
		if ok {
			kept = append(kept, id)
		}
	}
	if level == enhanceOff || level == "" {
		return "", kept, nil
	}
	if ok, err := known(level); err != nil || !ok {
		return "", kept, err
	}
	return level, kept, nil
}

// Enhance rewrites the prompt, and any negative prompt, of a job that names an Improve Prompt
// level or an add-on that writes, just before it runs. A failed rewrite fails the job, saying why,
// rather than running the prompt as typed. A prompt that is only adapted to its model's guide
// (settings.EnhanceGuides) is finished already, so it runs as written where the model has no guide or the
// text model can't adapt it. adapted reports whether it was. A motion prompt an assistant already
// wrote (finishedMotion) runs as it is.
func (s *Service) Enhance(ctx context.Context, a accounts.Account, job *jobs.Job, params map[string]json.RawMessage) (adapted bool, err error) {
	var prompt, negative string
	style, adds := job.Enhance, slices.ContainsFunc(job.EnhanceAddOns, settings.AddOnWrites)
	if style == "" && !adds || json.Unmarshal(params["prompt"], &prompt) != nil {
		return false, nil
	}
	if style != settings.EnhanceGuides && s.finishedMotion(ctx, a, *job, prompt) {
		return false, nil
	}
	_ = json.Unmarshal(params["negative_prompt"], &negative)
	target := job.Model
	if style == settings.EnhanceGuides {
		guide, err := s.guideFor(ctx, a, job.Model, negative != "" || adds)
		switch {
		case ctx.Err() != nil:
			return false, ctx.Err()
		case err != nil:
			slog.Warn("Look up a prompting guide", "job", job.ID, "model", job.Model, "error", err)
			prompthistory.Skip(job, params, "Not adapted to the model, as its prompting guide couldn't be read")
		}
		if target = guide; guide == "" {
			if style, target = "", job.Model; !adds {
				return false, nil
			}
		}
	}
	adapted = style == settings.EnhanceGuides
	// The writer hears only of LoRAs with a guide to follow; the Library adds trigger words afterwards.
	var loras, loraTexts []string
	if adapted || job.EnhanceAddOns == nil || slices.Contains(job.EnhanceAddOns, settings.AddOnGuides) {
		for _, l := range provenance.LoRAsOf(params) {
			loras = append(loras, l.Name)
		}
		if loras, loraTexts, err = s.loraGuides(ctx, a, loras); err != nil {
			return false, err
		}
	}
	key := enhanceKey{account: a.ID, run: job.RewriteRun(), model: target, style: style, addOns: strings.Join(job.EnhanceAddOns, ","), loras: strings.Join(loraTexts, "\x00"),
		aside: strings.Join(job.SetAside, "\x00"), prompt: prompt, negative: negative}
	written, err := s.enhanced.once(ctx, key, func() (enhancement, error) {
		return s.rewrite(ctx, a, job, style, loras, prompt, negative)
	})
	if err != nil {
		if ctx.Err() != nil {
			return false, err
		}
		slog.Warn("Enhance failed", "job", job.ID, "style", style, "trace", radiance.Trace(ctx), "error", err)
		if adapted && !adds {
			prompthistory.Skip(job, params, notAdapted)
			return false, nil
		}
		return false, unenhanced(err)
	}
	params["prompt"], _ = json.Marshal(written.prompt)
	step := provenance.StepEnhanced
	if adapted {
		step = provenance.StepAdapted
	}
	prompthistory.Note(job, params, step, written.model, written.guide)
	if written.negative != "" {
		params["negative_prompt"], _ = json.Marshal(written.negative)
		prompthistory.Note(job, params, provenance.StepNegative, written.model, "")
	}
	return adapted, nil
}

// notAdapted is why a prompt written for another model ran as it was.
const notAdapted = "Not adapted to the model, as no text model could rewrite it"

// finishedMotion reports whether an assistant already wrote the prompt of a clip a person queued, in
// the form the job's model reads. Enhancing it again would hold the clip up and pad its motion, so it
// is only enhanced once edited, or by a Chat or MCP call that asks for it.
func (s *Service) finishedMotion(ctx context.Context, a accounts.Account, job jobs.Job, prompt string) bool {
	screen := job.Origin == "" || job.Origin == provenance.OriginComposer || job.Origin == "compare"
	if job.Kind != "video" || !screen || !job.History.Finished(prompt) {
		return false
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		slog.Warn("Look up a clip's model", "job", job.ID, "model", job.Model, "error", err)
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, job.Model))
	if err != nil {
		slog.Warn("Look up a clip's prompt format", "job", job.ID, "model", job.Model, "error", err)
		return false
	}
	return motion.Adapted(prompt, prompting)
}

// cloudRewrites is how many of a run's prompts a cloud text model rewrites at once. A Radiance one
// takes one at a time, as more would share its cards with the pictures and outwait asking.LocalWait.
const cloudRewrites = 6

// rewriters is how many of a run's prompts may be rewritten at once for the account: a cloud model's,
// also where it writes because the Radiance one isn't loaded, else one.
func (s *Service) rewriters(ctx context.Context, a accounts.Account) int {
	writer, err := s.Texts().TextModel(ctx, a, "")
	if err != nil {
		return 1
	}
	m, err := s.Texts().Model(ctx, a, writer)
	if err != nil {
		return 1
	}
	id := m.ID
	if !modelnames.IsCloud(id) && m.Closed() {
		if m.Preset != nil && m.Preset.FallbackModel != "" {
			id = s.Texts().ModelID(ctx, a, m.Preset.FallbackModel)
		} else {
			other, _ := s.Texts().Spare(ctx, a, m)
			id = other.ID
		}
	}
	if modelnames.IsCloud(id) {
		return cloudRewrites
	}
	return 1
}

// guideFor is the text of a generation model's prompting guide, or "" without one. With negative, it
// tells a model that applies a negative prompt from one that doesn't, as their rewrites differ.
func (s *Service) guideFor(ctx context.Context, a accounts.Account, model string, negative bool) (string, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", err
	}
	texts, err := s.Guides(ctx, a, models, model)
	if err != nil || len(texts) == 0 {
		return "", err
	}
	if negative {
		c, err := s.Generation(ctx, models, model)
		if err != nil {
			return "", err
		}
		if c.Negative {
			texts = append(texts, "negative")
		}
	}
	return strings.Join(texts, "\x00"), nil
}

// loraGuides are how to prompt the LoRAs a prompt runs with, as the Library says: the names of those it
// has a guide or guidance for, and its text for each.
func (s *Service) loraGuides(ctx context.Context, a accounts.Account, names []string) (guided, texts []string, err error) {
	if len(names) == 0 {
		return nil, nil, nil
	}
	known, err := loras.Load(ctx, s.Store)
	if err != nil {
		return nil, nil, err
	}
	for _, name := range names[:min(8, len(names))] {
		found, err := guides.Texts(ctx, s.Store, a, []string{name})
		if err != nil {
			return nil, nil, err
		}
		if guidance := known.Of(name).Guidance; guidance != "" {
			found = append([]string{MenuText(guidance, 600)}, found...)
		}
		if len(found) > 0 {
			guided, texts = append(guided, name), append(texts, strings.Join(found, "\n"))
		}
	}
	return guided, texts, nil
}

// aboutLoRAs is what the Library says of each LoRA a change or clip runs with, for the writer that
// builds on them: what it is for, its trigger words and how to prompt it.
func (s *Service) aboutLoRAs(ctx context.Context, a accounts.Account, names []string) ([]string, error) {
	if len(names) == 0 {
		return nil, nil
	}
	known, err := loras.Load(ctx, s.Store)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, name := range names[:min(8, len(names))] {
		l := known.Of(name)
		about := []string{string(l.Role)}
		if !guides.Followed(ctx) {
			l.Guidance = ""
		}
		for _, text := range []string{l.Description, l.Guidance} {
			if text != "" {
				about = append(about, MenuText(text, 600))
			}
		}
		if triggers := l.Triggers(); len(triggers) > 0 {
			about = append(about, "trigger words: "+strings.Join(triggers[:min(8, len(triggers))], ", "))
		}
		guides, err := guides.Texts(ctx, s.Store, a, []string{name})
		if err != nil {
			return nil, err
		}
		out = append(out, MenuText(name, 80)+" ("+strings.Join(append(about, guides...), "; ")+")")
	}
	return out, nil
}

// run is the run a draft's prompt is for, of no known kind for a clip whose references may be more than its
// first and last frames. Only a job is known to have no references, as a draft may not say.
func (in Input) run(kind string) target.GuideRun {
	switch {
	case kind == "image" && len(in.ReferenceIDs) > 0:
		return target.GuideRun{Kind: "edit"}
	case kind == "video" && len(in.ReferenceIDs) > 0:
		if len(in.roles) == 0 || slices.ContainsFunc(in.roles, func(role string) bool { return role != "start" && role != "end" }) {
			return target.GuideRun{}
		}
		return target.GuideRun{Kind: kind, Opens: slices.Contains(in.roles, "start"), Ends: slices.Contains(in.roles, "end")}
	}
	return target.GuideRun{Kind: kind, Words: in.roles != nil && len(in.ReferenceIDs) == 0}
}

// unenhanced is a failed rewrite as its job reports it. A refusal is final, as its uncensored
// version has refused too where one may be asked; anything else runs again.
func unenhanced(err error) error {
	const instead = "or turn Enhance off to run it as written"
	failed := func(why string) error { return failures.Unwritten{Text: why + ", " + instead, Err: err} }
	_, none := errors.AsType[plugin.ToolError](err)
	switch {
	case errors.Is(err, radiance.ErrRefused):
		return failures.Permanent{Err: failed("The text model declined to enhance this prompt — edit it")}
	case none, errors.Is(err, choosing.ErrModel), errors.Is(err, choosing.ErrUnavailable), errors.Is(err, choosing.ErrNoModel):
		return failed("Enhance has no text model to write with — try again later")
	case radiance.Busy(err):
		return failed("The text model Enhance uses is busy or not answering — try again later")
	case errors.Is(err, ErrReply):
		return failed("The text model's rewrite of this prompt wasn't usable — try again")
	}
	return failed("Enhance couldn't rewrite this prompt — try again")
}

func (s *Service) rewrite(ctx context.Context, a accounts.Account, job *jobs.Job, style string, loras []string, prompt, negative string) (enhancement, error) {
	writer, err := s.Texts().TextModel(ctx, a, "")
	if err != nil {
		return enhancement{}, err
	}
	input := Input{Action: "rewrite", Model: writer, Prompt: prompt, Negative: strings.TrimSpace(negative), TemplateID: style, GenerationModel: job.Model, LoRAs: loras, setAside: job.SetAside, roles: []string{}}
	if job.EnhanceAddOns != nil {
		input.AddOns = &job.EnhanceAddOns
	}
	for _, ref := range job.References {
		input.ReferenceIDs, input.roles = append(input.ReferenceIDs, ref.ID), append(input.roles, ref.Role)
	}
	ctx, writers := asking.WithWriters(ctx)
	draft, err := s.Assist(ctx, a, input)
	if err != nil {
		return enhancement{}, err
	}
	out := enhancement{prompt: strings.TrimSpace(draft.Text), negative: draft.Negative, model: writers.Last(), guide: draft.Guide}
	if out.prompt == "" {
		return enhancement{}, ErrReply
	}
	return out, nil
}

// negativeOnly is a rewrite with no level or style: the prompt as typed, with a negative prompt
// written for a model that applies one when Negative Prompt asks for it.
func (s *Service) negativeOnly(ctx context.Context, a accounts.Account, input Input, write bool) (Draft, error) {
	out := Draft{Text: input.Prompt}
	if !write || input.GenerationModel == "" {
		return out, nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return Draft{}, err
	}
	c, err := s.Generation(ctx, models, input.GenerationModel)
	if err != nil || !c.Negative {
		return out, err
	}
	written, err := s.Assist(ctx, a, Input{Action: "negative", Model: input.Model, Prompt: input.Prompt, GenerationModel: input.GenerationModel,
		Context: input.Context, LoRAs: input.LoRAs, ReferenceIDs: input.ReferenceIDs})
	out.Negative = written.Text
	return out, err
}

// maxChange is how much of the change asked for a step keeps, in bytes.
const maxChange = 300
