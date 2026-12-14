package chat

import (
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
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var embedded embed.FS

type Plugin struct{}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

type service struct {
	plugin.Services
	saved    savedSteps
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
	// recreating holds the recreations being written, by item and model.
	recreating map[string]bool
	// libreChat is nil unless studio.yaml names LibreChat's database to import from.
	libreChat      libreChat
	libreChatEvery time.Duration
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	// drafts holds the reply each running turn has streamed so far, by conversation, for threads
	// opened mid-reply; s.mu guards it.
	drafts map[string]*draft
	// enhanced keeps the prompts written for jobs that ask for enhancement.
	enhanced enhanceMemo
}

// draft is the text and reasoning a turn's reply has streamed so far.
type draft struct {
	Turn     string `json:"turn"`
	Text     string `json:"text"`
	Thinking string `json:"thinking"`
}

// stream publishes streamed text or reasoning and keeps it for threads opened later.
func (s *service) stream(account int64, c Conversation, kind, text string) {
	s.mu.Lock()
	d := s.drafts[c.ID]
	if d == nil || d.Turn != c.Turn {
		d = &draft{Turn: c.Turn}
		s.drafts[c.ID] = d
	}
	if kind == "delta" {
		d.Text += text
	} else {
		d.Thinking += text
	}
	s.mu.Unlock()
	s.Publish(account, kind, map[string]string{"conversationId": c.ID, "turn": c.Turn, "text": text})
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

var errInput = errors.New("Invalid Chat input")
var errModel = errors.New("Choose an available chat model")
var errImages = errors.New("Choose up to 8 of your own images")
var errBlind = errors.New("This chat model cannot read images")
var errIdle = errors.New("No reply is running in this conversation")
var errStopped = errors.New("stopped by the user")
var errRunning = errors.New("A reply is already running in this conversation")
var errStopping = errors.New("Studio is stopping")
var errUnavailable = errors.New("Not available yet: no chat model can write suggestions without holding up other work")

type settings struct {
	LibreChat *struct {
		MongoURLEnv string        `yaml:"mongo-url-env" doc:"The environment variable holding LibreChat's MongoDB URL, naming its database; Studio only reads it." example:"LIBRECHAT_MONGO_URL"`
		Interval    time.Duration `yaml:"interval" doc:"How often Studio imports." example:"15m"`
	} `yaml:"librechat" doc:"Imports each account's LibreChat conversations that called Studio's MCP tools, matched by single sign-on subject, as chats. Optional."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	s := &service{Services: deps, saved: savedSteps{items: map[savedKey]saved{}, writing: map[savedKey]bool{}}, recreating: map[string]bool{}, running: map[string]context.CancelCauseFunc{}, drafts: map[string]*draft{}}
	tasks := []func(context.Context){s.shutdown}
	if cfg.LibreChat != nil {
		url, err := plugin.Env("librechat.mongo-url-env", cfg.LibreChat.MongoURLEnv)
		if err != nil {
			return plugin.Contribution{}, err
		}
		if cfg.LibreChat.Interval <= 0 {
			return plugin.Contribution{}, errors.New("librechat.interval is required")
		}
		if s.libreChat, err = openLibreChat(url); err != nil {
			return plugin.Contribution{}, err
		}
		s.libreChatEvery = cfg.LibreChat.Interval
		tasks = append(tasks, s.syncLibreChat)
	}
	migrations, _ := fs.Sub(embedded, "migrations")
	return plugin.Contribution{
		Migrations: migrations, Init: s.initial, Tools: s.tools(), Prepare: s.prepareEnhance, Expand: s.enhance,
		Events: []string{"conversation.changed", "conversation.deleted", "message", "messages.deleted", "messages.removed", "delta", "thinking", "turn", "next-steps", "recreation"},
		Tasks:  tasks,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: s.models},
			{Method: "POST", Path: "/assistant", Handler: s.assistant},
			{Method: "POST", Path: "/assistant/inspect", Handler: s.inspect},
			{Method: "GET", Path: "/next-steps/{id}", Handler: s.savedNextSteps},
			{Method: "GET", Path: "/recreate/{id}", Handler: s.recreate},
			{Method: "POST", Path: "/animate", Handler: s.animate(true)},
			{Method: "POST", Path: "/animate/prompts", Handler: s.animate(false)},
			{Method: "POST", Path: "/edit", Handler: s.edit},
			{Method: "POST", Path: "/more", Handler: s.more},
			{Method: "GET", Path: "/conversations", Handler: s.conversations},
			{Method: "POST", Path: "/conversations", Handler: s.conversations},
			{Method: "GET", Path: "/conversations/{id}", Handler: s.conversation},
			{Method: "PUT", Path: "/conversations/{id}", Handler: s.conversation},
			{Method: "DELETE", Path: "/conversations/{id}", Handler: s.conversation},
			{Method: "POST", Path: "/conversations/{id}/fork", Handler: s.fork},
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: s.start},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: s.resend},
			{Method: "DELETE", Path: "/conversations/{id}/messages/{messageId}", Handler: s.remove},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/steer", Handler: s.steer},
			{Method: "POST", Path: "/conversations/{id}/regenerate", Handler: s.regenerate},
			{Method: "POST", Path: "/conversations/{id}/stop", Handler: s.stop},
			{Method: "GET", Path: "/tools", Handler: s.listTools},
			{Method: "POST", Path: "/tools/{tool}", Handler: s.callTool},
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
		var m radiance.Model
		m.ID, m.Capabilities.Chat, m.Capabilities.Tools, m.Capabilities.ImageInput = id, true, true, s.cloudVision(id)
		return m, s.mayUse(ctx, a, id)
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return radiance.Model{}, err
	}
	return chatModel(models, id)
}

// cloudModels lists the Cloud plugin's chat models the account may use: none without cloud model
// access, and uncensored ones only with uncensored model access.
func (s *service) cloudModels(ctx context.Context, a store.Account) ([]string, error) {
	if s.Cloud.Models == nil || !a.Access.Features["cloudModels"] {
		return nil, nil
	}
	ids, err := s.Cloud.Models(ctx)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(slices.Clone(ids), func(id string) bool {
		return strings.HasSuffix(id, "-uncensored") && !a.Access.Features["uncensoredModels"]
	}), nil
}

// cloudVision reports whether a cloud model reads images: the configured assistant.vision-model does.
func (s *service) cloudVision(id string) bool {
	return s.Assistant != nil && id == s.Assistant.Vision
}

// mayUse checks that the account may still chat with a model.
func (s *service) mayUse(ctx context.Context, a store.Account, id string) error {
	if !radiance.CloudModel(id) {
		return s.Store.CheckModel(ctx, a, id)
	}
	ids, err := s.cloudModels(ctx, a)
	if err == nil && !slices.Contains(ids, id) {
		err = errModel
	}
	return err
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

func respond(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, errModel), errors.Is(err, errGeneration), errors.Is(err, errInput), errors.Is(err, library.ErrStyle):
		plugin.Problem(w, 400, err.Error())
	case errors.Is(err, errImages), errors.Is(err, errBlind):
		plugin.JSON(w, 400, map[string]string{"error": err.Error(), "field": "images"})
	case errors.Is(err, errReply):
		plugin.Problem(w, 502, err.Error())
	case errors.Is(err, context.DeadlineExceeded):
		plugin.Problem(w, 504, "The chat model took too long to answer")
	case errors.Is(err, errRunning), errors.Is(err, errIdle):
		plugin.Problem(w, 409, err.Error())
	case errors.Is(err, errUnavailable), errors.Is(err, errStopping):
		plugin.Problem(w, 503, err.Error())
	default:
		return plugin.Respond(w, err, "Chat record not found")
	}
	return false
}

func (s *service) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	models, err := s.Radiance.Catalogue(r.Context(), s.Store, a)
	if !respond(w, err) {
		return
	}
	list := []any{}
	for _, m := range models {
		if !m.Capabilities.Chat {
			continue
		}
		card := map[string]any{}
		if err := json.Unmarshal(m.Card, &card); err != nil {
			plugin.Internal(w, err)
			return
		}
		card["name"] = radiance.ModelName(m.ID)
		list = append(list, card)
	}
	clouds, err := s.cloudModels(r.Context(), a)
	if err != nil {
		// Radiance's models still chat while the gateway is out.
		slog.Warn("Studio could not list the cloud chat models", "error", err)
	}
	for _, id := range clouds {
		list = append(list, map[string]any{"id": id, "name": radiance.CloudModelName(id), "cloud": true,
			"capabilities": map[string]bool{"image": s.cloudVision(id)}})
	}
	// Default is the text model a writer or a new chat uses when nobody chose one; empty when none fits.
	fallback, _ := s.writer(r.Context(), a, "")
	plugin.JSON(w, 200, map[string]any{"data": list, "default": fallback})
}

func (s *service) finish(ctx context.Context, a store.Account, c Conversation, last *Message, failure error) {
	// A stopped turn leaves the conversation idle, its partial reply saved.
	stopped := failure != nil && errors.Is(context.Cause(ctx), errStopped)
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	status, message := "idle", ""
	if failure != nil && !stopped {
		status, message = "failed", failed(failure)
		slog.Warn("Chat reply interrupted", "conversation", c.ID, "error", failure)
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
		s.Publish(a.ID, "message", map[string]any{"conversationId": c.ID, "message": m})
	}
	if stopped {
		status = "stopped"
	}
	s.Publish(a.ID, "turn", map[string]string{"conversationId": c.ID, "turn": c.Turn, "status": status, "error": message})
	if failure == nil && last != nil {
		s.title(ctx, a.ID, c, last.Content)
	}
}

// failed names why a reply failed, briefly, for the chat to show beside Retry.
func failed(err error) string {
	var refused *radiance.HTTPError
	errors.As(err, &refused)
	switch {
	case errors.Is(err, context.Canceled):
		return "Studio stopped during this reply"
	case refused != nil && (refused.Status == http.StatusTooManyRequests || refused.Status == http.StatusServiceUnavailable):
		return "The model is busy"
	case refused != nil && refused.Status == http.StatusBadRequest && tooLong.MatchString(refused.Message):
		return "Too long for this model"
	case errors.Is(err, radiance.ErrEnded):
		return "Radiance stopped this reply"
	}
	return "Studio could not finish this reply"
}

// tooLong matches a refusal of a prompt beyond the model's context, as Radiance and cloud gateways word it.
var tooLong = regexp.MustCompile(`(?i)context|too long|shorter prompt`)

func allowedTool(name string, tool plugin.Tool, a store.Account, allowGeneration bool) bool {
	// Chat offers no destructive tool: only an MCP client asks the user before deleting work.
	if tool.MCPOnly || tool.Destructive || !tool.Allowed(a) {
		return false
	}
	if tool.Mutates {
		return allowGeneration
	}
	if name == "rewrite_prompt" || name == "suggest_prompt" || name == "suggest_negative" || name == "suggest_loras" {
		return a.Access.Features["promptAssistant"]
	}
	return true
}

// assistantSchema is a tool's schema as Chat's assistant sees it, without the arguments that choose
// the generation model: a model named in conversation shapes the prompt, never where it runs.
func assistantSchema(tool plugin.Tool, admin bool) (json.RawMessage, error) {
	schema := tool.Schema(admin)
	if len(tool.Routing) == 0 {
		return schema, nil
	}
	var parsed struct {
		Type                 string                     `json:"type"`
		AdditionalProperties bool                       `json:"additionalProperties"`
		Properties           map[string]json.RawMessage `json:"properties"`
		Required             []string                   `json:"required"`
	}
	if err := json.Unmarshal(schema, &parsed); err != nil {
		return nil, err
	}
	for _, name := range tool.Routing {
		delete(parsed.Properties, name)
	}
	parsed.Required = slices.DeleteFunc(parsed.Required, func(name string) bool { return slices.Contains(tool.Routing, name) })
	return json.Marshal(parsed)
}

// assistantArguments drops the arguments choosing the generation model that Chat's assistant
// passed anyway and puts in the person's own choice: new images (not edits of references) on their
// image model and new videos and animations on their video model. Where the assistant gave no
// count it makes one result rather than the account's Image Count or the item's own.
func assistantArguments(name string, tool plugin.Tool, raw json.RawMessage, gen generation) json.RawMessage {
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil || args == nil {
		return raw
	}
	for _, key := range tool.Routing {
		delete(args, key)
	}
	switch name {
	case "generate":
		var kind string
		var references []int64
		_ = json.Unmarshal(args["kind"], &kind)
		_ = json.Unmarshal(args["references"], &references)
		model := gen.Image
		if kind == "video" {
			model = gen.Video
		} else if len(references) > 0 {
			model = ""
		}
		if model != "" {
			args["models"], _ = json.Marshal([]string{model})
		}
	case "animate":
		if gen.Video != "" {
			args["generation_model"], _ = json.Marshal(gen.Video)
		}
	}
	if _, ok := args["count"]; !ok && slices.Contains([]string{"edit_image", "generate", "reuse"}, name) {
		args["count"] = json.RawMessage("1")
	}
	out, err := json.Marshal(args)
	if err != nil {
		return raw
	}
	return out
}

// generationCost is how many runs and results a call queues, as its arguments ask: each prompt on
// each model, or each item, makes count results, in one run unless it makes videos or variations.
func generationCost(name string, tool plugin.Tool, args json.RawMessage) (jobs, results int) {
	if !tool.Generates {
		return 0, 0
	}
	var parsed struct {
		Prompt  string   `json:"prompt"`
		Prompts []string `json:"prompts"`
		Models  []string `json:"models"`
		IDs     []int64  `json:"ids"`
		Kind    string   `json:"kind"`
		Count   int      `json:"count"`
	}
	_ = json.Unmarshal(args, &parsed)
	items := max(1, len(parsed.IDs))
	if name == "generate" {
		items = (len(parsed.Prompts) + min(1, len(parsed.Prompt))) * max(1, len(parsed.Models))
	}
	count := max(1, parsed.Count)
	if name == "more_like_this" && parsed.Count == 0 {
		count = 2
	}
	if parsed.Kind == "video" || name == "more_like_this" {
		return items * count, items * count
	}
	return items, items * count
}

// generationModels names the image and video models the person picked for the system prompt, with
// the prompting guides of the Radiance ones; a guide Radiance can't look up now is left out.
func (s *service) generationModels(ctx context.Context, account int64, gen generation) (string, error) {
	var out strings.Builder
	var models []radiance.Model
	for _, picked := range []struct{ kind, id string }{{"Images", gen.Image}, {"Videos", gen.Video}} {
		if picked.id == "" {
			continue
		}
		if radiance.CloudModel(picked.id) {
			out.WriteString("\n" + picked.kind + " run on " + radiance.CloudModelName(picked.id) + ".")
			continue
		}
		out.WriteString("\n" + picked.kind + " run on " + radiance.ModelName(picked.id) + ".")
		a, err := s.Store.EnabledAccount(ctx, account)
		if err != nil {
			return "", err
		}
		if models == nil {
			if models, err = s.Radiance.Catalogue(ctx, s.Store, a); err != nil {
				slog.Warn("Chat could not look up the prompting guides", "error", err)
				continue
			}
		}
		guides, err := s.guides(ctx, a, models, picked.id, "rewrite")
		if err != nil {
			return "", err
		}
		if len(guides) > 0 {
			out.WriteString(" Its prompting guide:\n" + strings.Join(guides, "\n"))
		}
	}
	return out.String(), nil
}

// taste is the account's steering for an area as lines for the system prompt, or nothing while
// the Taste plugin is off.
func (s *service) taste(ctx context.Context, account int64, area string) (string, error) {
	if !s.Enabled("taste") {
		return "", nil
	}
	steering, err := taste.SteeringFor(ctx, s.Store, account, area)
	if err != nil || len(steering.Lines()) == 0 {
		return "", err
	}
	return "\nThe person's taste, as data:\n" + strings.Join(steering.Lines(), "\n"), nil
}
