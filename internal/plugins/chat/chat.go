// Package chat is Studio's conversations and the writing its text models do for other screens.
//
// Of Taste, Chat follows the Always and Never rules, and the rest only once Chats is turned on in
// Taste. Chat has no image model selector. Iterate rewrites the prompt to make a change, never
// pasting the instruction into it.
package chat

import (
	"cmp"
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

//go:embed migrations/*.sql
var embedded embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Talks with models that make and edit media."
}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

type service struct {
	plugin.Services
	saved       savedSteps
	mu          sync.Mutex
	stopping    bool
	wg          sync.WaitGroup
	lastCleaned atomic.Int64
	// recreating holds the recreations being written, by item and model.
	recreating map[string]bool
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	// batches are the generate calls whose prompts are queueing one by one, by conversation; s.mu
	// guards it.
	batches map[string]*batch
	// drafts holds the reply each running turn has streamed so far, by conversation, for threads
	// opened mid-reply; s.mu guards it.
	drafts map[string]*draft
	// waiting is what each running reply waits for before its first token, by conversation; s.mu
	// guards it.
	waiting map[string]string
	// enhanced keeps the prompts written for jobs that ask for enhancement.
	enhanced enhanceMemo
	plans    clipPlans
	// preloadSem bounds concurrent background next-steps preloads on new media.
	preloadSem chan struct{}
}

// draft is the text and reasoning a turn's reply has streamed so far.
type draft struct {
	Turn     string `json:"turn"`
	Text     string `json:"text"`
	Thinking string `json:"thinking"`
}

// stream publishes streamed text or reasoning and keeps it for threads opened later.
func (s *service) stream(account int64, c Conversation, kind events.Kind[streamedText], text string) {
	s.mu.Lock()
	d := s.drafts[c.ID]
	if d == nil || d.Turn != c.Turn {
		d = &draft{Turn: c.Turn}
		s.drafts[c.ID] = d
	}
	if kind == replyStreamed {
		d.Text += text
	} else {
		d.Thinking += text
	}
	s.mu.Unlock()
	kind.Publish(s.Publish, account, streamedText{c.ID, c.Turn, text})
}

// draftOf is the reply a conversation has streamed so far, nil when none is under way.
func (s *service) draftOf(id string) *draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d := s.drafts[id]; d != nil {
		copied := *d
		return &copied
	}
	return nil
}

var (
	conversationChanged = events.Of[Conversation]("chat.conversation.changed")
	draftDropped        = events.Of[droppedDraft]("chat.draft.dropped")
	messageSaved        = events.Of[threadMessage]("chat.message")
	messagesDeleted     = events.Of[deletedMessages]("chat.messages.deleted")
	messagesRemoved     = events.Of[removedAfter]("chat.messages.removed")
	nextStepsReady      = events.Of[nextStepsWritten]("chat.next-steps")
	presetsChanged      = events.Of[struct{}]("chat.presets.changed")
	recreationReady     = events.Of[recreation]("chat.recreation")
	replyStreamed       = events.Of[streamedText]("chat.delta")
	thinkingStreamed    = events.Of[streamedText]("chat.thinking")
	trailStepReady      = events.Of[trailStepWritten]("chat.trail-step")
)

type threadMessage struct {
	ConversationID string  `json:"conversationId"`
	Message        Message `json:"message"`
}

type deletedMessages struct {
	ConversationID string  `json:"conversationId"`
	IDs            []int64 `json:"ids"`
}

// removedAfter says a thread drops every message after one, as another branch takes their place.
type removedAfter struct {
	After          int64  `json:"after"`
	ConversationID string `json:"conversationId"`
}

// droppedDraft says a reply is being written again, so what it had streamed no longer counts.
type droppedDraft struct {
	ConversationID string `json:"conversationId"`
}

type streamedText struct {
	ConversationID string `json:"conversationId"`
	Turn           string `json:"turn"`
	Text           string `json:"text"`
}

var errInput = errors.New("Invalid Chat input")
var errModel = errors.New("Choose an available text model")

// errToolRounds ends a turn whose model kept calling tools instead of replying.
var errToolRounds = errors.New("Chat reached its tool-round limit")
var errBlank = errors.New("The model sent an empty reply — try again or switch models")
var errImages = errors.New("Choose up to 8 of your own images")
var errBlind = errors.New("This text model cannot read images")
var errNoMessage = errors.New("This chat has no message to answer")
var errIdle = errors.New("No reply is running in this conversation")
var errStopped = errors.New("stopped by the user")
var errRunning = errors.New("A reply is already running in this conversation")
var errStopping = errors.New("Studio is stopping")
var errUnavailable = errors.New("No text model is free right now")

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Chat has no plugin settings")
	}
	s := &service{Services: deps, saved: savedSteps{items: map[savedKey]saved{}, writing: map[savedKey]uint64{}, latest: map[savedKey]uint64{}}, recreating: map[string]bool{}, running: map[string]context.CancelCauseFunc{}, drafts: map[string]*draft{}, waiting: map[string]string{}, preloadSem: make(chan struct{}, 2)}
	tasks := []func(context.Context){s.shutdown, s.resume}
	migrations, _ := fs.Sub(embedded, "migrations")
	return plugin.Contribution{
		Migrations: migrations, Tools: s.tools(), Prepare: s.prepare, Expand: s.expand,
		Chats:   &plugin.Chats{Conversations: conversations, Thread: thread, Said: said, Origin: s.chatOrigin, Shots: s.shots},
		Observe: map[string]func(int64, any){store.MediaCreated.Name(): s.preloadNextSteps},
		Tasks:   tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: handle(200, s.models)},
			{Method: "POST", Path: "/assistant", Handler: handle(200, s.assistant)},
			{Method: "POST", Path: "/assistant/inspect", Handler: handle(200, s.inspect)},
			{Method: "POST", Path: "/assistant/moodboard", Handler: handle(200, s.moodboard)},
			{Method: "POST", Path: "/assistant/trail-step", Handler: plugin.Raw[trailStepInput, trailStepStarted]("json", s.trailStep)},
			{Method: "GET", Path: "/next-steps/{id}", Handler: plugin.Raw[nextStepsQuery, nextStepsAnswer]("json", s.savedNextSteps)},
			{Method: "GET", Path: "/recreate/{id}", Handler: plugin.Raw[recreateQuery, recreateAnswer]("json", s.recreate)},
			{Method: "POST", Path: "/animate", Handler: handle(202, s.animate(true))},
			{Method: "POST", Path: "/animate/prompts", Handler: handle(200, s.animate(false))},
			{Method: "POST", Path: "/edit", Handler: handle(202, s.edit)},
			{Method: "POST", Path: "/more", Handler: handle(202, s.More)},
			{Method: "GET", Path: "/conversations", Handler: handle(200, s.listConversations)},
			{Method: "POST", Path: "/conversations", Handler: handle(201, s.createConversation)},
			{Method: "GET", Path: "/conversations/{id}", Handler: handle(200, s.openConversation)},
			{Method: "PUT", Path: "/conversations/{id}", Handler: handle(200, s.editConversation)},
			{Method: "DELETE", Path: "/conversations/{id}", Handler: handle(200, s.deleteConversation)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/run", Handler: handle(202, s.runCall)},
			{Method: "POST", Path: "/conversations/{id}/calls/{callId}/allow", Handler: handle(202, s.allowCall)},
			{Method: "PUT", Path: "/conversations/{id}/draft", Handler: handle(200, s.setUnsent)},
			{Method: "POST", Path: "/conversations/{id}/fork", Handler: handle(201, s.fork)},
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: handle(202, s.start)},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(202, s.resend)},
			{Method: "DELETE", Path: "/conversations/{id}/messages/{messageId}", Handler: handle(200, s.remove)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/steer", Handler: handle(202, s.steer)},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/version", Handler: handle(200, s.version)},
			{Method: "POST", Path: "/conversations/{id}/regenerate", Handler: handle(202, s.regenerate)},
			{Method: "POST", Path: "/conversations/{id}/stop", Handler: handle(202, s.stop)},
			{Method: "POST", Path: "/files", Handler: plugin.Raw[fileUpload, File]("json", s.upload)},
			{Method: "GET", Path: "/files/{fileId}", Handler: plugin.Raw[plugin.None, plugin.File]("binary", s.file)},
			{Method: "GET", Path: "/presets", Handler: handle(200, s.sharedPresets)},
			{Method: "PUT", Path: "/presets", Handler: handle(200, s.savePreset)},
			{Method: "DELETE", Path: "/presets", Handler: handle(200, s.deletePreset)},
			{Method: "GET", Path: "/tools", Handler: handle(200, s.listTools)},
		},
	}, nil
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wg.Wait()
}

func (s *service) model(ctx context.Context, a store.Account, id string) (radiance.Model, error) {
	if id == "" {
		return radiance.Model{}, errModel
	}
	if radiance.CloudModel(id) {
		models, err := s.cloudModels(ctx, a)
		if err != nil {
			return radiance.Model{}, err
		}
		return chatModel(models, id)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return radiance.Model{}, err
	}
	return chatModel(models, id)
}

// cloudModels lists the Cloud plugin's chat models the account may use: none without cloud model
// access, and uncensored ones only with uncensored model access.
func (s *service) cloudModels(ctx context.Context, a store.Account) ([]radiance.Model, error) {
	if s.Cloud.Models == nil || !a.Access.Features["cloudModels"] {
		return nil, nil
	}
	models, err := s.Cloud.Models(ctx)
	if err != nil {
		return nil, err
	}
	var restricted *store.Restricted
	if !a.Access.Features["uncensoredModels"] {
		restricted, err = s.Store.RestrictedModels(ctx)
		if err != nil {
			return nil, err
		}
	}
	return slices.DeleteFunc(slices.Clone(models), func(m radiance.Model) bool {
		return restricted.Has(m.ID)
	}), nil
}

// mayUse checks that the account may still chat with a model.
func (s *service) mayUse(ctx context.Context, a store.Account, id string) error {
	if !radiance.CloudModel(id) {
		return s.Store.CheckModel(ctx, a, id)
	}
	models, err := s.cloudModels(ctx, a)
	if err == nil {
		_, err = chatModel(models, id)
	}
	return err
}

// writerModel is the model that writes a chat's prompts: the account's uncensored writer
// (UncensoredWriter) where it asked for one, else a local conversation model itself, else the cloud
// assistant model, else the conversation's. A cloud chat's prompts never move to a local model. The
// ctx returned says why it was chosen.
func (s *service) writerModel(ctx context.Context, a store.Account, conversationModel string) (context.Context, string) {
	if own := s.UncensoredWriter(ctx, a).ID; own != "" && !s.localUncensored(ctx, conversationModel) {
		return radiance.Because(ctx, own, store.ReasonUncensored), own
	}
	if radiance.CloudModel(conversationModel) && s.Assistant != nil {
		if model, _ := s.Assistant.For(ctx); radiance.CloudModel(model) && !s.Assistant.CloudOut(ctx) {
			if _, err := s.model(ctx, a, model); err == nil {
				return radiance.Because(ctx, model, store.ReasonDefault), model
			}
		}
	}
	return kept(ctx), conversationModel
}

// choreModel picks a fast, low-cost model for mechanical Chat chores (summaries and run naming)
// instead of spending a frontier conversation model's tokens:
// takes the account's uncensored writer (UncensoredWriter) where it asked for one, else
// keeps a local conversation model (already resident), else prefers a free idle resident Radiance
// chat model, else the configured assistant model, falling back to conversationModel. The ctx
// returned says why it was chosen.
func (s *service) choreModel(ctx context.Context, a store.Account, conversationModel string) (context.Context, string) {
	if own := s.UncensoredWriter(ctx, a).ID; own != "" && !s.localUncensored(ctx, conversationModel) {
		return radiance.Because(ctx, own, store.ReasonUncensored), own
	}
	if !radiance.CloudModel(conversationModel) {
		return kept(ctx), conversationModel
	}
	if s.Radiance != nil {
		if models, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
			if resident, ok := radiance.ResidentChat(models, ""); ok {
				if fleet, ferr := s.Radiance.FleetLoad(ctx); ferr == nil {
					busy := slices.ContainsFunc(fleet.Models, func(m radiance.FleetModel) bool {
						return !m.Adapter && (m.InFlight > 0 || m.Waiting > 0 || m.State == "loading")
					})
					if !busy {
						return radiance.Because(ctx, resident, store.ReasonIdle), resident
					}
				}
			}
		}
	}
	if s.Assistant != nil {
		model, away := s.Assistant.For(radiance.WithBackground(ctx))
		if model != "" && (!radiance.CloudModel(model) || !s.Assistant.CloudOut(ctx)) {
			if _, err := s.model(ctx, a, model); err == nil {
				why := store.ReasonDefault
				if away {
					why = store.ReasonAway
				}
				return radiance.Because(ctx, model, why), model
			}
		}
	}
	return ctx, conversationModel
}

// chat answers with a cloud model through the Cloud plugin's gateway, else with Radiance.
func (s *service) chat(ctx context.Context, model string, messages []radiance.ChatMessage, tools []radiance.ChatTool, delta func(string)) (radiance.ChatMessage, error) {
	if !radiance.CloudModel(model) {
		return s.Radiance.Chat(ctx, model, messages, tools, delta)
	}
	if s.Cloud.Converse == nil {
		return radiance.ChatMessage{}, errModel
	}
	return s.Cloud.Converse(ctx, model, messages, tools, delta)
}

func chatModel(models []radiance.Model, id string) (radiance.Model, error) {
	for _, m := range models {
		if m.ID == id && m.Capabilities.Chat {
			return m, nil
		}
	}
	return radiance.Model{}, errModel
}

// answer is an error as a route answers it: Chat's own with their statuses, others as Studio's.
func answer(err error) error {
	switch {
	case errors.Is(err, errModel), errors.Is(err, errGeneration), errors.Is(err, errInput), errors.Is(err, errNoMessage), errors.Is(err, library.ErrTemplate):
		return plugin.InputError(err.Error())
	case errors.Is(err, errImages), errors.Is(err, errBlind):
		return queue.FieldError{Field: "images", Err: err}
	case errors.Is(err, errFiles), errors.Is(err, errDocuments):
		return queue.FieldError{Field: "files", Err: err}
	case errors.Is(err, radiance.ErrRefused):
		return plugin.Refuse(http.StatusBadGateway, radiance.ErrRefused.Error())
	case errors.Is(err, errReply):
		return plugin.Refuse(http.StatusBadGateway, err.Error())
	case errors.Is(err, context.DeadlineExceeded):
		return plugin.Refuse(http.StatusGatewayTimeout, "The text model took too long to answer")
	case errors.Is(err, errRunning), errors.Is(err, errIdle):
		return plugin.ConflictError(err.Error())
	case errors.Is(err, errUnavailable), errors.Is(err, errNoVision), errors.Is(err, errStopping):
		return plugin.Refuse(http.StatusServiceUnavailable, err.Error())
	}
	return plugin.Missing(err, "Chat record not found")
}

func respond(w http.ResponseWriter, err error) bool { return plugin.Respond(w, answer(err), "") }

type textModels struct {
	// Automatic is Default with no text model chosen, for Administration › Generation to name.
	Automatic string `json:"automatic"`
	// Data are Radiance's cards as they stand, with Studio's additions, and cloud models alike.
	Data []any `json:"data"`
	// Default is the text model a writer or a new chat uses when nobody chose one; empty when none fits.
	Default string `json:"default"`
	// Uncensored is the one a writer uses in its place with Uncensored Writing on; empty when none fits or Default is one.
	Uncensored string `json:"uncensored"`
	// Vision says Inspect Image has a model to read images with.
	Vision bool `json:"vision"`
}

func (s *service) models(ctx context.Context, a store.Account, _ plugin.None) (textModels, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return textModels{}, plugin.UpstreamError(err)
	}
	names, err := library.ModelNames(ctx, s.Store)
	if err != nil {
		return textModels{}, err
	}
	unreviewed, err := s.Store.Unreviewed(ctx, "models")
	if err != nil {
		return textModels{}, err
	}
	disabled, err := s.Store.Disabled(ctx, "models")
	if err != nil {
		return textModels{}, err
	}
	// A pool's member is the pool to a person: it takes the pool's name, and the picker leaves it out.
	poolOf := map[string]radiance.Model{}
	for _, m := range models {
		for _, member := range m.Pool {
			poolOf[member] = m
		}
	}
	list := []any{}
	for _, m := range models {
		if !m.Capabilities.Chat {
			continue
		}
		card := map[string]any{}
		if err := json.Unmarshal(m.Card, &card); err != nil {
			return textModels{}, err
		}
		named := m
		if pool, ok := poolOf[m.ID]; ok {
			named = pool
		}
		card["name"] = library.ModelName(named, names[named.ID])
		card["member"] = m.Member
		// Pickers leave out a model turned off or no administrator has reviewed unless it is the one chosen.
		card["unreviewed"], card["disabled"] = unreviewed[m.ID], disabled[m.ID]
		list = append(list, card)
	}
	slices.SortStableFunc(list, func(a, b any) int {
		return cmp.Compare(a.(map[string]any)["name"].(string), b.(map[string]any)["name"].(string))
	})
	clouds, err := s.cloudModels(ctx, a)
	if err != nil {
		// Radiance's models still chat while the gateway is out.
		slog.Warn("Studio could not list the cloud chat models", "error", err)
	}
	for _, m := range clouds {
		list = append(list, map[string]any{"id": m.ID, "name": radiance.CloudModelName(m.ID), "cloud": true, "unreviewed": unreviewed[m.ID], "disabled": disabled[m.ID],
			"max_model_len": m.MaxModelLen, "capabilities": map[string]bool{"documents": m.Capabilities.Documents, "image": m.Capabilities.ImageInput,
				"reasoning": m.Capabilities.Reasoning}})
	}
	out := textModels{Data: list, Vision: a.Access.Features["promptAssistant"] && s.Assistant.ReadsImages(ctx, models)}
	out.Default, _ = s.textModel(ctx, a, "")
	uncensored, err := s.Assistant.Uncensored(ctx, s.Radiance, s.Store, a)
	if err != nil {
		return textModels{}, err
	}
	if !s.localUncensored(ctx, out.Default) {
		out.Uncensored = uncensored.ID
	}
	out.Automatic, _ = tools.UnsetModel(ctx, s.Services, a, "chat")
	return out, nil
}

func (s *service) finish(ctx context.Context, a store.Account, c Conversation, last *Message, failure error) {
	// A stopped turn leaves the conversation idle, its partial reply saved.
	stopped := failure != nil && errors.Is(context.Cause(ctx), errStopped)
	// A turn Studio's shutdown cut stays running, and resumes when Studio starts again.
	if failure != nil && !stopped && s.Context.Err() != nil {
		return
	}
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	status, message := "idle", ""
	if failure != nil && !stopped {
		status, message = "failed", failed(failure)
		slog.Warn("Chat reply interrupted", "conversation", c.ID, "trace", radiance.Trace(ctx), "error", failure)
	}
	if stopped {
		// A reply stopped before its first word is kept empty, so the thread still shows it stopped.
		if last == nil {
			last = &Message{ChatMessage: radiance.ChatMessage{Role: "assistant"}, Stats: &Stats{Model: c.Model}}
		}
		if last.Stats != nil {
			last.Stats.Stopped = true
		}
	}
	var records []Message
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if last != nil {
			var err error
			records, err = appendMessages(ctx, tx, c, *last)
			if err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET status=?,error=?,updated_at=?
			WHERE id=? AND account_id=? AND turn=?`, status, message, time.Now().UnixMilli(), c.ID, a.ID, c.Turn)
		return err
	})
	if err != nil {
		slog.Error("save Chat reply", "conversation", c.ID, "error", err)
		return
	}
	for _, m := range records {
		messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, m})
	}
	if stopped {
		status = "stopped"
	}
	plugin.ChatTurnEnded.Publish(s.Publish, a.ID, plugin.ChatTurn{ConversationID: c.ID, Turn: c.Turn, Status: status, Error: message, Title: c.Title})
}

// failed says why a reply failed: one plain sentence for the thread to show beside Retry, then on
// the next line, when there is one, the reason as reported, which the thread keeps folded away.
func failed(err error) string {
	refused, _ := errors.AsType[*radiance.HTTPError](err)
	ended, _ := errors.AsType[*radiance.StreamError](err)
	held, isHeld := errors.AsType[queue.HeldError](err)
	switch {
	case radiance.MadeWay(err):
		return radiance.MadeWayReason
	case ended != nil && ended.Upstream == "" && radiance.LoadFailure(ended.Code) != "":
		return ended.Error()
	case ended != nil && radiance.IsBillingError(0, ended.Message, ended.Code):
		return radiance.BillingErrorMessage
	case ended != nil:
		return because(cmp.Or(ended.Upstream, "Radiance")+" stopped this reply", ended.Error())
	case isHeld:
		return held.Error()
	case errors.Is(err, errModel), errors.Is(err, errBlank), errors.Is(err, safety.ErrRefused):
		return err.Error()
	case errors.Is(err, errToolRounds):
		return "Reached the tool-round limit — send a follow-up to continue"
	case errors.Is(err, radiance.ErrUnusable):
		return "The model returned an unreadable reply — try again or switch models"
	case refused != nil && refused.Upstream == "" && radiance.LoadFailure(refused.Code) != "":
		return refused.Error()
	case errors.Is(err, context.Canceled):
		return "Studio stopped during this reply"
	case refused != nil && radiance.IsBillingError(refused.Status, refused.Message, refused.Code):
		return radiance.BillingErrorMessage
	case refused != nil && refused.Status == http.StatusBadGateway && refused.Upstream != "":
		return radiance.GatewayErrorMessage
	case refused != nil && (refused.Status == http.StatusTooManyRequests || refused.Status == http.StatusServiceUnavailable && refused.Message != ""):
		return "The model is busy"
	case refused != nil && refused.Status == http.StatusBadRequest && tooLong.MatchString(refused.Message):
		return "Too long for this model"
	case refused != nil && radiance.SafeMessage(refused.Message) != "":
		return because("The model could not reply", refused.Message)
	case refused != nil && refused.Status >= http.StatusBadGateway && refused.Status <= http.StatusGatewayTimeout:
		return "The model server returned a temporary error — try again"
	case refused != nil && refused.Status >= http.StatusInternalServerError:
		return "The model server returned an error"
	case refused != nil:
		return "The model refused this message — edit it or switch models"
	case errors.Is(err, context.DeadlineExceeded):
		return "The model took too long to reply"
	case errors.Is(err, radiance.ErrEnded):
		if strings.Contains(err.Error(), "Cloud gateway") {
			return "Cloud gateway stopped this reply"
		}
		return "Radiance stopped this reply"
	case radiance.Lost(err):
		return "Could not reach the model — try again in a moment"
	}
	return "Studio could not finish this reply"
}

// because puts a server's reason on the line after what, or leaves it out when it isn't safe to show.
func because(what, reason string) string {
	if reason = radiance.SafeMessage(reason); reason == "" {
		return what
	}
	return what + "\n" + radiance.Truncate(reason, 300)
}

// tooLong matches a refusal of a prompt beyond the model's context, as Radiance and cloud gateways word it.
var tooLong = regexp.MustCompile(`(?i)context|too long|shorter prompt`)

func allowedTool(name string, tool plugin.Tool, a store.Account) bool {
	// Chat offers no destructive tool: only an MCP client asks the user before deleting work.
	if tool.MCPOnly || tool.Destructive || !tool.Allowed(a) {
		return false
	}
	switch name {
	case "rewrite_prompt", "suggest_prompt", "suggest_negative", "inspect_image", "moodboard", "edit", "more_like_this":
		return a.Access.Features["promptAssistant"]
	case "suggest_loras":
		return a.Access.Features["promptAssistant"] && a.Access.Features["loras"]
	}
	return true
}

// assistantArguments tidies a call: "model" becomes the models generate takes, and where the
// assistant gave no count it makes one result rather than the account's Image Count or the item's own.
func assistantArguments(name string, raw json.RawMessage) json.RawMessage {
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil || args == nil {
		return raw
	}
	if name == "generate" {
		delete(args, "repeat")
		delete(args, "scenes")
		// Some models write "model", as one ID or a list, however often the tool refuses it.
		if _, named := args["models"]; !named {
			var one string
			var many []string
			switch {
			case json.Unmarshal(args["model"], &one) == nil && one != "":
				args["models"], _ = json.Marshal([]string{one})
				delete(args, "model")
			case json.Unmarshal(args["model"], &many) == nil:
				if len(many) > 0 {
					args["models"] = args["model"]
				}
				delete(args, "model")
			}
		}
		// Some write no LoRAs as a word rather than leaving them out.
		var loras string
		if json.Unmarshal(args["loras"], &loras) == nil && (loras == "" || strings.EqualFold(loras, "none")) {
			delete(args, "loras")
		}
	}
	if _, ok := args["count"]; !ok && slices.Contains([]string{"edit", "generate", "reuse"}, name) {
		args["count"] = json.RawMessage("1")
	}
	out, err := json.Marshal(args)
	if err != nil {
		return raw
	}
	return out
}

// generationModels names the account's default image and video models for the system prompt, with
// the prompting guides of the Radiance ones, the video one only where video says the chat is about
// video; a guide Radiance can't look up now is left out.
func (s *service) generationModels(ctx context.Context, account int64, video bool) (string, error) {
	work, _, err := s.Store.Work(ctx)
	if err != nil {
		return "", err
	}
	prefs, err := s.Store.Preferences(ctx, account)
	if err != nil {
		return "", err
	}
	work = work.For(prefs)
	a, err := s.Store.EnabledAccount(ctx, account)
	if err != nil {
		return "", err
	}
	var out strings.Builder
	var models []radiance.Model
	for _, picked := range []struct{ kind, id, label string }{{"image", work.ImageModel, "Images"}, {"video", work.VideoModel, "Videos"}} {
		if picked.id == "" {
			continue
		}
		// A class names the model it comes to now; without Radiance to pick one, it goes unsaid.
		if picked.id, err = tools.ResolveModel(ctx, s.Services, a, picked.kind, picked.id); err != nil {
			slog.Warn("Chat could not pick the default model", "kind", picked.kind, "error", err)
			continue
		}
		if s.Queue.ProviderOf(picked.kind, picked.id) == store.ProviderCloud &&
			(!a.Access.Features["cloudModels"] || s.Cloud == nil || s.Cloud.Generation == nil) {
			continue
		}
		out.WriteString("\n" + picked.label + " run on " + radiance.NameOfModel(ctx, s.Store, picked.id) + " (model ID " + picked.id + ") unless you name another model.")
		if models == nil {
			if models, err = s.Radiance.Catalogue(ctx, s.Store, a); err != nil {
				slog.Warn("Chat could not look up the prompting guides", "error", err)
				continue
			}
		}
		guides, err := s.guides(ctx, a, models, picked.id)
		if err != nil {
			return "", err
		}
		switch {
		case len(guides) == 0:
		case picked.kind == "video" && !video:
			out.WriteString(" Read its prompting guide with models before writing a video prompt.")
		default:
			out.WriteString("\n" + prompts.Guide(picked.id, guides))
		}
	}
	return out.String(), nil
}

// sampledTaste is how many liked words and tags a writer sees, drawn afresh each time.
const sampledTaste = 12

// taste is the account's steering for an area as lines for the system prompt, and in Chats the
// latest five notes on their taste, or nothing while the Taste plugin is off.
func (s *service) taste(ctx context.Context, account int64, area string) (string, error) {
	steering, _, err := s.writing(ctx, account, area)
	return steering, err
}

// writing is taste for a writer of prompts, with the check every prompt Studio writes passes: why it
// must be written again for naming what Taste never includes, or "". Never doesn't cover the words
// in own, which are what the person typed or the prompt being changed.
func (s *service) writing(ctx context.Context, account int64, area string, own ...string) (steering string, unwanted func(prompt string) string, err error) {
	return s.writingWith(ctx, account, area, func(all taste.Steering) taste.Steering { return all.Sampled(seeded(), sampledTaste) }, own)
}

// changing is writing for a writer that changes an existing prompt or remakes an item, which sees only
// taste's limits.
func (s *service) changing(ctx context.Context, account int64, own ...string) (steering string, unwanted func(prompt string) string, err error) {
	return s.writingWith(ctx, account, "writing", taste.Steering.Limits, own)
}

// writingWith is writing with what keep leaves of the steering.
func (s *service) writingWith(ctx context.Context, account int64, area string, keep func(taste.Steering) taste.Steering, own []string) (steering string, unwanted func(prompt string) string, err error) {
	var never []string
	steering, err = s.tasteOf(ctx, account, area, func(all taste.Steering) taste.Steering {
		all = all.Allowing(own...)
		never = all.Phrases()
		return keep(all)
	})
	return steering, func(prompt string) string { return taste.Unwanted(prompt, never) }, err
}

// chatTaste is a chat's steering without the words and tags the person likes, which stays the same
// from reply to reply so the prompt it leads is cached, and those drawn for this reply.
func (s *service) chatTaste(ctx context.Context, account int64) (steering, liked string, err error) {
	steering, err = s.tasteOf(ctx, account, "chats", func(all taste.Steering) taste.Steering {
		rest, words := all.Apart()
		if drawn := prompts.Sample(seeded(), words, sampledTaste); len(drawn) > 0 {
			names := make([]string, len(drawn))
			for i, r := range drawn {
				names[i] = r.ID
			}
			liked = "\nSome of what they like, drawn for this reply, as data; lean toward it where the request leaves room: " + strings.Join(names, ", ") + "."
		}
		return rest
	})
	return steering, liked, err
}

// tasteOf is taste with only what keep leaves of the steering.
func (s *service) tasteOf(ctx context.Context, account int64, area string, keep func(taste.Steering) taste.Steering) (string, error) {
	if !s.Enabled("taste") || s.Taste == nil || s.Taste.Steering == nil {
		return "", nil
	}
	steering, err := s.Taste.Steering(ctx, account, area)
	if err != nil {
		return "", err
	}
	lines := keep(steering).Lines()
	if area == "chats" && steering.On && s.Taste.Notes != nil {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			notes, err := s.Taste.Notes(ctx, tx, account, 5)
			for _, n := range notes {
				lines = append(lines, "Their note: "+n.Text)
			}
			return err
		}); err != nil {
			return "", err
		}
	}
	if len(lines) == 0 {
		return "", nil
	}
	return "\n" + prompts.Taste(lines), nil
}
