package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

const recentMotionCount = 10

// customTheme lets the person's instruction decide what happens.
const customTheme = "custom"

const maxModifiers = 3

// AnimateInput turns gallery items into videos: an image becomes the opening frame and a video is
// extended from its last frame. Prompt skips the writer with a reviewed prompt for one item.
type AnimateInput struct {
	IDs             []int64  `json:"ids"`
	Model           string   `json:"model,omitempty"`
	GenerationModel string   `json:"generationModel"`
	Theme           string   `json:"theme,omitempty"`
	Instruction     string   `json:"instruction,omitempty"`
	Modifiers       []string `json:"modifiers,omitempty"`
	Seconds         float64  `json:"seconds,omitempty"`
	Prompt          string   `json:"prompt,omitempty"`
	// Context is the person's direction for the item, alongside any theme or instruction; Studio
	// adds the item's own origin context itself.
	Context string `json:"context,omitempty"`
	// Trail is the Iterate trail the clips join, kept as their origin reference.
	Trail string `json:"trail,omitempty"`
	// switched marks a GenerationModel picked in place of a default Radiance no longer serves.
	switched bool
	// Count is how many videos each item makes; one when unset.
	Count int `json:"count,omitempty"`
}

type motionDraft struct {
	ID     int64  `json:"id"`
	Prompt string `json:"prompt,omitempty"`
	// Summary names the approach Pick for Me chose.
	Summary string `json:"summary,omitempty"`
	// Error says why Studio couldn't write or queue this item; the others still run.
	Error string `json:"error,omitempty"`
}

type animateResult struct {
	Prompts []motionDraft `json:"prompts"`
	Jobs    []store.Job   `json:"jobs"`
}

// maxTakes is the most different prompts one item's clips get; more clips than that share them.
const maxTakes = 8

// motionWriters bounds how many motion prompts one request writes at once.
const motionWriters = 4

// animateBrief is the motion writer's brief for a request's items, and the chat model that writes.
type animateBrief struct {
	motion.Brief
	writerModel string
	// picks is a Pick for Me theme, whose summary names what it chose.
	picks bool
}

// animatedSeconds is the clip length Animate makes unless the person chose one, as 5 seconds holds
// barely two events.
const animatedSeconds = 8

// clipSeconds is the length an item is animated for: the account's own, else animatedSeconds where
// the model makes it in one go, else the model's usual one, 0 when unknown.
func (s *service) clipSeconds(ctx context.Context, a store.Account, video queue.Capabilities, model string) (float64, error) {
	work, _, err := s.Store.Work(ctx)
	if err != nil {
		return 0, err
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return 0, err
	}
	if chosen := work.For(prefs).VideoSeconds; chosen > 0 {
		return float64(chosen), nil
	}
	if l := video.Length; l != nil && l.FPS > 0 && animatedSeconds*l.FPS >= float64(l.MinFrames) && animatedSeconds*l.FPS <= float64(l.MaxFrames) {
		return animatedSeconds, nil
	}
	return s.defaultSeconds(ctx, a, model)
}

// defaultSeconds is the clip length a video model makes when a request names none, 0 when unknown.
func (s *service) defaultSeconds(ctx context.Context, a store.Account, model string) (float64, error) {
	prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: "video", Provider: s.Queue.ProviderOf("video", model), Model: model, Request: json.RawMessage(`{"prompt":"x"}`)})
	if err != nil {
		return 0, err
	}
	var params struct{ Seconds json.Number }
	_ = json.Unmarshal(prepared.Request, &params)
	seconds, _ := params.Seconds.Float64()
	return seconds, nil
}

func (s *service) animateBrief(ctx context.Context, a store.Account, models []radiance.Model, input AnimateInput) (animateBrief, error) {
	video, err := s.generation(ctx, models, input.GenerationModel)
	if err != nil || video.Kind != "video" {
		return animateBrief{}, errGeneration
	}
	brief := animateBrief{Brief: motion.Brief{Model: input.GenerationModel, Audio: video.Audio, Seconds: input.Seconds, Explicit: a.Access.Features["uncensoredModels"]}, writerModel: input.Model}
	for _, m := range models {
		if m.ID == input.GenerationModel {
			brief.Family = m.Metadata.FamilyName
		}
	}
	if input.Seconds < 0 || input.Seconds > 60 || len(input.Instruction) > 2000 || len(input.Context) > 2000 || len(input.Modifiers) > maxModifiers {
		return brief, errInput
	}
	brief.Context = strings.TrimSpace(input.Context)
	if brief.Seconds == 0 {
		// The writer paces the clip to the length it is made at.
		if brief.Seconds, err = s.clipSeconds(ctx, a, video, input.GenerationModel); err != nil {
			return brief, err
		}
	}
	if input.Prompt != "" {
		return brief, nil
	}
	theme := input.Theme
	if theme == "" && input.Instruction != "" {
		theme = customTheme
	}
	// What the person says themselves wins, then the template, then the modifiers.
	brief.Decided = motion.Named(input.Instruction)
	switch theme {
	case "":
		// With neither, the writer finds the scene in the image alone.
	case customTheme:
		if strings.TrimSpace(input.Instruction) == "" {
			return brief, fmt.Errorf("%w: describe what should happen", errInput)
		}
		if brief.Decided.Events {
			brief.Directed = true
			brief.Theme = "Custom: the person's instruction decides what happens. Make it happen with what is in the frame, and build the beats, camera and any sound around it without changing it. Bring in only what the instruction names, entering naturally (from out of frame, through a door) rather than appearing from nowhere.\nInstruction: " + input.Instruction
		} else {
			brief.Theme = "Custom: film it as the person's instruction says; what happens is yours to choose.\nInstruction: " + input.Instruction
		}
	default:
		style, err := s.style(ctx, a, "animate", theme)
		if err != nil {
			return brief, err
		}
		if style.Modifier {
			return brief, library.ErrTemplate
		}
		brief.picks = style.Pick
		if brief.Theme, err = style.Direction(ctx, s.Store, a, "", nil); err != nil {
			return brief, err
		}
		brief.Settle(style.Decides())
		if input.Instruction != "" {
			brief.Theme += "\nThe person adds: " + input.Instruction
		}
	}
	var kept []string
	for i, id := range input.Modifiers {
		if slices.Contains(input.Modifiers[:i], id) {
			continue
		}
		style, err := s.style(ctx, a, "animate", id)
		if errors.Is(err, library.ErrTemplate) {
			// An account may still have a retired modifier ticked.
			continue
		}
		if err != nil {
			return brief, err
		}
		if !style.Modifier {
			return brief, library.ErrTemplate
		}
		if style.Opposes != "" && slices.Contains(kept, style.Opposes) || !style.Suits(video) {
			continue
		}
		kept = append(kept, id)
		brief.Modifiers = append(brief.Modifiers, style.Instruction)
		brief.Settle(style.Decides())
	}
	// Speech the person asks for themselves outlasts a modifier that rules it out.
	if own := motion.Named(input.Instruction); own.Speech && !own.Silent {
		brief.Decided.Silent = false
	}
	if s.Enabled("taste") && s.Taste != nil && s.Taste.Steering != nil {
		steering, err := s.Taste.Steering(ctx, a.ID, "writing")
		if err != nil {
			return brief, err
		}
		brief.Taste = steering.Lines()
		brief.Never, brief.Avoided = steering.Phrases(), append(steering.Avoided(), steering.Dislikes.Text)
		if steering.On && s.Taste.Notes != nil {
			if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
				notes, err := s.Taste.Notes(ctx, tx, a.ID, 5)
				for _, n := range notes {
					brief.Taste = append(brief.Taste, "Their note: "+n.Text)
				}
				return err
			}); err != nil {
				return brief, err
			}
		}
	}
	brief.Guides, err = s.guides(ctx, a, models, input.GenerationModel)
	return brief, err
}

// itemOriginContext pulls concise origin context (Dream's card and project brief, chat
// title/instructions/opening & the turns that made it, set/item notes, or Iterate trail steps) from the
// database—walking up derived parents when needed—so Animate, Edit, Recreate and suggestions adapt
// automatically from any screen.
func (s *service) itemOriginContext(ctx context.Context, account int64, item store.Media) string {
	var parts []string
	hasSetTitle := item.SetTitle != ""
	if hasSetTitle {
		parts = append(parts, "Series / set: "+radiance.Truncate(strings.TrimSpace(item.SetTitle), 140))
	}
	hasSetNotes := strings.TrimSpace(item.SetNotes) != ""
	if hasSetNotes {
		parts = append(parts, "Set notes: "+radiance.Line(item.SetNotes, 240))
	}
	if note := radiance.Line(item.Notes, 240); note != "" {
		parts = append(parts, "Item notes: "+note)
	}
	origin := item
	for hops := 0; origin.OriginRef == "" && origin.ParentID != nil && *origin.ParentID > 0 && hops < 3; hops++ {
		parent, err := s.Store.Media(ctx, account, *origin.ParentID)
		if err != nil {
			break
		}
		if !hasSetTitle && parent.SetTitle != "" {
			hasSetTitle = true
			parts = append(parts, "Series / set: "+radiance.Truncate(strings.TrimSpace(parent.SetTitle), 140))
		}
		if !hasSetNotes && strings.TrimSpace(parent.SetNotes) != "" {
			hasSetNotes = true
			parts = append(parts, "Set notes: "+radiance.Line(parent.SetNotes, 240))
		}
		origin = parent
	}
	if s.Enabled("dream") && s.Dream != nil && s.Dream.Origin != nil {
		parts = append(parts, s.Dream.Origin(ctx, account, item, origin)...)
	}
	parts = append(parts, s.chatOrigin(ctx, account, item, origin)...)
	return strings.Join(parts, "\n")
}

// upTo lists, as SQL for a message's ID in ?1, it and the messages before it on its branch, for
// `id IN branch`.
const upTo = `WITH RECURSIVE branch(id) AS (SELECT ?1
	UNION ALL SELECT m.parent FROM chat_messages m JOIN branch b ON m.id=b.id WHERE m.parent<>0) `

// madeAt is the message whose result lists the job that made an item, or the nearest of its parents
// the chat made, and that message's turn; without one, the end of the chat's branch.
func madeAt(ctx context.Context, tx *sql.Tx, account int64, chat string, media int64) (id int64, turn string, err error) {
	err = tx.QueryRowContext(ctx, `WITH RECURSIVE line(id,job,parent,depth) AS (SELECT id,job_id,parent_id,0 FROM media WHERE id=?2 AND account_id=?3
			UNION ALL SELECT m.id,m.job_id,m.parent_id,l.depth+1 FROM media m JOIN line l ON m.id=l.parent WHERE m.account_id=?3 AND l.depth<3)
		SELECT c.id,c.turn FROM line l JOIN jobs j ON j.id=l.job JOIN chat_messages c ON c.conversation_id=?1 AND c.role='tool' AND c.queue=''
			AND EXISTS(SELECT 1 FROM json_tree(iif(json_valid(c.content),c.content,'null')) n
				WHERE n.type='object' AND n.value->>'id' IN (j.id,j.retry_of) AND n.value->>'status' IS NOT NULL)
		ORDER BY l.depth,c.id LIMIT 1`, chat, media, account).Scan(&id, &turn)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT head,turn FROM chat_conversations WHERE id=?`, chat).Scan(&id, &turn)
	}
	return id, turn, err
}

// chatOrigin reads the chat title and direction with its opening request, the requests that led to
// an item and the reply that made it, or the Iterate trail's steps, for an item originating from
// Chat or Iterate.
func (s *service) chatOrigin(ctx context.Context, account int64, _, origin store.Media) []string {
	var parts []string
	switch {
	case origin.Origin == "chat" && origin.OriginRef != "":
		var title, instructions, firstUser, lastAssistant string
		var recentUsers []string
		_ = s.Store.Read(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx,
				`SELECT title, instructions FROM chat_conversations WHERE account_id=? AND id=?`,
				account, origin.OriginRef,
			).Scan(&title, &instructions); err != nil {
				return err
			}
			end, turn, err := madeAt(ctx, tx, account, origin.OriginRef, origin.ID)
			if err != nil {
				return err
			}
			_ = tx.QueryRowContext(ctx, upTo+
				`SELECT content FROM chat_messages WHERE id IN branch AND role='user' AND trim(content)<>'' ORDER BY id ASC LIMIT 1`, end,
			).Scan(&firstUser)
			rows, err := tx.QueryContext(ctx, upTo+
				`SELECT content FROM chat_messages WHERE id IN branch AND role='user' AND trim(content)<>'' ORDER BY id DESC LIMIT 2`, end)
			if err == nil {
				defer rows.Close()
				for rows.Next() {
					var content string
					if rows.Scan(&content) == nil {
						recentUsers = append(recentUsers, radiance.Line(content, 200))
					}
				}
			}
			// What the reply said once it had made the item, else the last it said before.
			_ = tx.QueryRowContext(ctx, upTo+
				`SELECT content FROM chat_messages WHERE conversation_id=?2 AND queue='' AND role='assistant' AND trim(content)<>''
				 AND (id IN branch OR id>?1 AND turn=?3) ORDER BY id>?1 DESC, abs(id-?1) LIMIT 1`, end, origin.OriginRef, turn,
			).Scan(&lastAssistant)
			return nil
		})
		if strings.TrimSpace(title) != "" {
			parts = append(parts, "Source chat: "+radiance.Truncate(strings.TrimSpace(title), 140))
		}
		if strings.TrimSpace(instructions) != "" {
			parts = append(parts, "Chat direction: "+radiance.Line(instructions, 240))
		}
		slices.Reverse(recentUsers)
		firstClean := radiance.Line(firstUser, 200)
		if firstClean != "" && !slices.Contains(recentUsers, firstClean) {
			parts = append(parts, "Opening chat request: "+firstClean)
		}
		for _, turn := range recentUsers {
			parts = append(parts, "User request in chat: "+turn)
		}
		if note := radiance.Line(lastAssistant, 200); note != "" {
			parts = append(parts, "Assistant context in chat: "+note)
		}
	case strings.HasPrefix(origin.OriginRef, "trail:"):
		var steps []string
		_ = s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx,
				`SELECT DISTINCT coalesce(nullif(trim(s.title),''), substr(m.prompt,1,160))
				 FROM media m LEFT JOIN sets s ON s.id=m.set_id
				 WHERE m.account_id=? AND m.origin_ref=? AND m.deleted_at IS NULL
				 ORDER BY m.id DESC LIMIT 4`,
				account, origin.OriginRef,
			)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var line string
				if rows.Scan(&line) == nil && strings.TrimSpace(line) != "" {
					steps = append(steps, radiance.Line(line, 160))
				}
			}
			return rows.Err()
		})
		slices.Reverse(steps)
		for _, step := range steps {
			parts = append(parts, "Trail step: "+step)
		}
	}
	return parts
}

// combineContext merges automatic origin context with any explicit UI or user direction.
func (s *service) combineContext(ctx context.Context, account int64, item store.Media, explicit string) string {
	explicit = strings.TrimSpace(explicit)
	origin := s.itemOriginContext(ctx, account, item)
	// When an image was generated as the recreated opening frame of a reference video, feed the
	// cached video description so Animate recreates the original clip's motion, camera and pacing.
	if item.Kind == "image" && item.ParentID != nil {
		if parent, err := s.Store.Media(ctx, account, *item.ParentID); err == nil && parent.Kind == "video" {
			if desc, _, err := s.recreation(ctx, parent.ID, ""); err == nil && strings.TrimSpace(desc) != "" {
				cue := "Recreate the motion, camera movement, pacing and mood of this reference clip:\n" + strings.TrimSpace(desc)
				if origin == "" {
					origin = cue
				} else {
					origin = origin + "\n" + cue
				}
			}
		}
	}
	switch {
	case origin == "":
		return explicit
	case explicit == "":
		return origin
	case strings.Contains(explicit, origin):
		return explicit
	default:
		return origin + "\n" + explicit
	}
}

// recentMotions returns action summaries of the account's latest videos so Animate avoids
// repeating the same movement and camera move across clips.
func (s *service) recentMotions(ctx context.Context, account int64) []string {
	var out []string
	_ = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT prompt FROM media WHERE account_id=? AND kind='video' AND deleted_at IS NULL AND trim(prompt)<>''
			 ORDER BY id DESC LIMIT ?`, account, recentMotionCount)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var prompt string
			if rows.Scan(&prompt) == nil {
				if preview := motion.ActionPreview(prompt); preview != "" {
					out = append(out, preview)
				}
			}
		}
		return rows.Err()
	})
	return out
}

func (s *service) writeMotion(ctx context.Context, a store.Account, b animateBrief, item store.Media) (motion.Written, error) {
	ctx = radiance.WithJob(ctx, "motion")
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	b.Context = s.combineContext(ctx, a.ID, item, b.Context)
	var images []string
	if s.Media != nil {
		if m, err := s.model(ctx, a, b.writerModel); err == nil && m.Capabilities.ImageInput {
			// A clip is continued from the frame it ends on.
			picture := func() (string, error) { return s.Media.ThumbnailURL(item, 1<<20) }
			if item.Kind == "video" {
				picture = func() (string, error) { return s.Media.LastFrameURL(ctx, item, 2<<20) }
			}
			if image, err := picture(); err == nil && image != "" {
				b.Seeing = true
				images = []string{image}
			}
		}
	}
	messages := b.Messages()
	if len(images) > 0 {
		messages[1].Images = images
	}
	written, err := writeAs(ctx, s, a, b.writerModel, messages, func(w *motion.Written) string {
		problem := b.Check(w)
		if w.Usable() && item.Kind == "video" && item.Prompt != "" {
			const repeats = "Your prompt repeats the previous clip's action; advance from the final frame into a new beat and camera move instead of replaying it."
			got, prev := h3.Descriptive(w.Prompt), h3.Descriptive(item.Prompt)
			if strings.EqualFold(strings.Join(strings.Fields(got), " "), strings.Join(strings.Fields(prev), " ")) {
				return w.Refuse(repeats)
			}
			if problem == "" && prompts.Overlap(got, prev, "") >= 0.45 {
				return repeats
			}
		}
		return problem
	})
	return written, err
}

func (s *service) wantedMotion(ctx context.Context, a store.Account, prompt string) error {
	if !s.Enabled("taste") || s.Taste == nil || s.Taste.Broken == nil {
		return nil
	}
	never, _, err := s.Taste.Broken(ctx, a.ID, h3.Descriptive(prompt))
	if err != nil {
		return err
	}
	if len(never) == 0 {
		return nil
	}
	quoted := make([]string, len(never))
	for i, phrase := range never {
		quoted[i] = `"` + phrase + `"`
	}
	return plugin.Ruled{Rule: "taste", Err: plugin.ToolError{Message: "Your taste never includes " + strings.Join(quoted, ", ") + "; rewrite the prompt without them"}}
}

// Animate writes a motion prompt for each item, unless one was reviewed, and queues the videos
// in one batch. With run false it only writes the prompts for review.
func (s *service) Animate(ctx context.Context, a store.Account, input AnimateInput, run bool) (animateResult, error) {
	result := animateResult{Prompts: []motionDraft{}, Jobs: []store.Job{}}
	if !store.ValidSelection(input.IDs) || len(input.IDs) > queue.MaxReuse || len(input.Prompt) > 16384 || len(input.Trail) > 64 ||
		input.Prompt != "" && len(input.IDs) != 1 || input.Count < 0 || input.Count > store.MaxImageCount {
		return result, errInput
	}
	if input.Prompt == "" && !a.Access.Features["promptAssistant"] {
		return result, store.FeatureError("promptAssistant")
	}
	found, err := s.Store.MediaByID(ctx, a.ID, input.IDs)
	if err != nil {
		return result, err
	}
	items := make([]store.Media, 0, len(input.IDs))
	for _, id := range input.IDs {
		item, ok := found[id]
		if !ok {
			return result, sql.ErrNoRows
		}
		if item.Kind != "image" && item.Kind != "video" {
			return result, errInput
		}
		items = append(items, item)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return result, err
	}
	// A raw prose prompt sent to MiniMax H3 (for example from Chat's animate tool) lacks H3's
	// required sections and <Picture 1> anchor: route it through the motion writer as a custom
	// direction so H3 receives its own format, while keeping already-formatted H3 prompts as-is.
	if input.Prompt != "" && a.Access.Features["promptAssistant"] {
		for _, m := range models {
			if m.ID == input.GenerationModel && m.Metadata.FamilyName == motion.H3Family {
				if !strings.Contains(input.Prompt, "integrated_multimodal_description:") {
					if input.Model == "" {
						if writer, wErr := s.writer(ctx, a, ""); wErr == nil {
							input.Model = writer
						}
					}
					if input.Model != "" {
						input.Theme, input.Instruction, input.Prompt = customTheme, input.Prompt, ""
					}
				}
				break
			}
		}
	}
	brief, err := s.animateBrief(ctx, a, models, input)
	if err != nil {
		return result, err
	}
	if input.Prompt != "" {
		if err := s.wantedMotion(ctx, a, input.Prompt); err != nil {
			return result, err
		}
	} else {
		if _, err := s.model(ctx, a, input.Model); err != nil {
			return result, err
		}
		brief.Recent = s.recentMotions(ctx, a.ID)
	}
	// Each clip gets a plan and prompt of its own, so several of one picture differ as much as those
	// of several pictures, up to maxTakes; a prompt someone reviewed makes them all.
	takes := 1
	if run && input.Prompt == "" {
		takes = min(maxTakes, max(1, input.Count))
	}
	plans := s.plans.latest(a.ID)
	rng := seeded()
	result.Prompts = make([]motionDraft, len(items)*takes)
	drawn := make([]motion.Plan, len(result.Prompts))
	slots := make(chan struct{}, motionWriters)
	var wg sync.WaitGroup
	for i := range result.Prompts {
		item, itemBrief := items[i/takes], brief
		itemBrief.Opening = &item
		result.Prompts[i] = motionDraft{ID: item.ID}
		if input.Prompt != "" {
			result.Prompts[i].Prompt = itemBrief.Finish(input.Prompt)
			continue
		}
		itemBrief.Direct(plans, rng)
		drawn[i] = *itemBrief.Plan
		plans = append([]motion.Plan{drawn[i]}, plans...)
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			written, err := s.writeMotion(ctx, a, itemBrief, item)
			if err != nil {
				slog.Warn("Studio could not write a motion prompt", "media", item.ID, "model", brief.writerModel, "error", err)
				if refused, ok := errors.AsType[*radiance.HTTPError](err); ok {
					result.Prompts[i].Error = because("Studio couldn't write this motion prompt", refused.Message)
				} else {
					result.Prompts[i].Error = "Studio couldn't write this motion prompt"
				}
				return
			}
			if err := s.wantedMotion(ctx, a, written.Prompt); err != nil {
				result.Prompts[i].Error = err.Error()
				return
			}
			result.Prompts[i].Prompt = written.Prompt
			if brief.picks {
				result.Prompts[i].Summary = written.Summary
			}
		})
	}
	wg.Wait()
	for i, plan := range drawn {
		if input.Prompt == "" && result.Prompts[i].Error == "" {
			s.plans.add(a.ID, plan)
		}
	}
	if !run {
		return result, nil
	}
	for n, item := range items {
		// The item's clips are shared among the prompts Studio could write for it.
		drafts := result.Prompts[n*takes : (n+1)*takes]
		var written []*motionDraft
		for i := range drafts {
			if drafts[i].Error == "" {
				written = append(written, &drafts[i])
			}
		}
		clips := max(1, input.Count)
		for i, draft := range written {
			in := store.JobInput{Prompt: draft.Prompt, Enhance: enhanceOff}
			if brief.Seconds > 0 {
				in.Seconds = &brief.Seconds
			}
			in.References = []store.Reference{{ID: item.ID}}
			job := in.Job("video", s.Queue.ProviderOf("video", input.GenerationModel))
			job.Model, job.ParentID, job.Action, job.OriginRef = input.GenerationModel, &item.ID, "animate", input.Trail
			if input.switched {
				job = s.Queue.Switched(job, "", "")
			}
			if err := s.Media.Extend(ctx, a.ID, &job); err != nil {
				draft.Error = "Studio couldn't read the clip's last frame"
				continue
			}
			share := clips / len(written)
			if i < clips%len(written) {
				share++
			}
			for range share {
				result.Jobs = append(result.Jobs, job)
			}
		}
	}
	if len(result.Jobs) == 0 {
		return result, nil
	}
	if err := s.Queue.AdmitBatch(ctx, a, result.Jobs, nil); err != nil {
		return result, err
	}
	return result, nil
}

// clipPlans keeps the plans of each account's latest clips, newest first, so the next ones differ.
// They start over with Studio, when any draw is as good as another.
type clipPlans struct {
	mu    sync.Mutex
	plans map[int64][]motion.Plan
}

func (c *clipPlans) latest(account int64) []motion.Plan {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.plans[account])
}

func (c *clipPlans) add(account int64, plan motion.Plan) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.plans == nil {
		c.plans = map[int64][]motion.Plan{}
	}
	plans := append([]motion.Plan{plan}, c.plans[account]...)
	c.plans[account] = plans[:min(len(plans), motion.PlanHistory)]
}

func (s *service) animate(run bool) plugin.Call[AnimateInput, animateResult] {
	return func(ctx context.Context, a store.Account, in AnimateInput) (animateResult, error) {
		return s.Animate(ctx, a, in, run)
	}
}
