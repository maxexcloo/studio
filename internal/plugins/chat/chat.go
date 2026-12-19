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
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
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
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	// drafts holds the reply each running turn has streamed so far, by conversation, for threads
	// opened mid-reply; s.mu guards it.
	drafts map[string]*draft
	// waiting is what each running reply waits for before its first token, by conversation; s.mu
	// guards it.
	waiting map[string]string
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

func (Plugin) Configure(deps plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	s := &service{Services: deps, saved: savedSteps{items: map[savedKey]saved{}, writing: map[savedKey]bool{}}, recreating: map[string]bool{}, running: map[string]context.CancelCauseFunc{}, drafts: map[string]*draft{}, waiting: map[string]string{}}
	tasks := []func(context.Context){s.shutdown, s.resume}
	migrations, _ := fs.Sub(embedded, "migrations")
	return plugin.Contribution{
		Migrations: migrations, Tools: s.tools(), Prepare: s.prepareEnhance, Expand: s.enhance,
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
			{Method: "PUT", Path: "/conversations/{id}/draft", Handler: s.setUnsent},
			{Method: "POST", Path: "/conversations/{id}/fork", Handler: s.fork},
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: s.start},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: s.resend},
			{Method: "DELETE", Path: "/conversations/{id}/messages/{messageId}", Handler: s.remove},
			{Method: "GET", Path: "/conversations/{id}/messages/{messageId}/speech", Handler: s.speech},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/steer", Handler: s.steer},
			{Method: "POST", Path: "/conversations/{id}/messages/{messageId}/version", Handler: s.version},
			{Method: "POST", Path: "/conversations/{id}/regenerate", Handler: s.regenerate},
			{Method: "POST", Path: "/conversations/{id}/stop", Handler: s.stop},
			{Method: "POST", Path: "/files", Handler: s.upload},
			{Method: "GET", Path: "/files/{fileId}", Handler: s.file},
			{Method: "GET", Path: "/tools", Handler: s.listTools},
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

// uncensoredProviders are the gateway providers that serve only uncensored models.
var uncensoredProviders = map[string]bool{"abliteration": true, "refuseless": true}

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
	return slices.DeleteFunc(slices.Clone(models), func(m radiance.Model) bool {
		uncensored := strings.HasSuffix(m.ID, "-uncensored") || uncensoredProviders[radiance.CloudProvider(m.ID)]
		return uncensored && !a.Access.Features["uncensoredModels"]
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
	case errors.Is(err, errModel), errors.Is(err, errGeneration), errors.Is(err, errInput), errors.Is(err, library.ErrTemplate):
		plugin.Problem(w, 400, err.Error())
	case errors.Is(err, errImages), errors.Is(err, errBlind):
		plugin.JSON(w, 400, map[string]string{"error": err.Error(), "field": "images"})
	case errors.Is(err, errFiles), errors.Is(err, errDocuments):
		plugin.JSON(w, 400, map[string]string{"error": err.Error(), "field": "files"})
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
	// A pool's member is the pool to a person: it takes the pool's name, and the picker leaves it out.
	poolOf := map[string]string{}
	for _, m := range models {
		for _, member := range m.Pool {
			poolOf[member] = m.ID
		}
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
		card["name"] = radiance.ModelName(cmp.Or(poolOf[m.ID], m.ID))
		card["member"] = m.Member
		list = append(list, card)
	}
	slices.SortStableFunc(list, func(a, b any) int {
		return cmp.Compare(a.(map[string]any)["name"].(string), b.(map[string]any)["name"].(string))
	})
	clouds, err := s.cloudModels(r.Context(), a)
	if err != nil {
		// Radiance's models still chat while the gateway is out.
		slog.Warn("Studio could not list the cloud chat models", "error", err)
	}
	list = append(list, cloudRows(clouds)...)
	// Default is the text model a writer or a new chat uses when nobody chose one; empty when none fits.
	fallback, _ := s.writer(r.Context(), a, "")
	plugin.JSON(w, 200, map[string]any{"data": list, "default": fallback})
}

// cloudRows are the picker's rows for the cloud chat models: the cloud aliases first, then each
// gateway provider's under its name.
func cloudRows(clouds []radiance.Model) []any {
	group := func(m radiance.Model) string {
		if provider := radiance.CloudProvider(m.ID); provider != "cloud" {
			return radiance.ModelName(provider)
		}
		return ""
	}
	slices.SortStableFunc(clouds, func(a, b radiance.Model) int { return strings.Compare(group(a), group(b)) })
	rows := []any{}
	for _, m := range clouds {
		rows = append(rows, map[string]any{"id": m.ID, "name": cloudName(m), "cloud": true, "provider": group(m),
			"max_model_len": m.MaxModelLen, "capabilities": map[string]bool{"documents": m.Capabilities.Documents, "image": m.Capabilities.ImageInput,
				"reasoning": m.Capabilities.Reasoning}})
	}
	return rows
}

// cloudName is a cloud chat model as the picker names it: the gateway's display name, else its ID
// after the provider read as words.
func cloudName(m radiance.Model) string {
	if radiance.CloudProvider(m.ID) == "cloud" {
		return radiance.CloudModelName(m.ID)
	}
	return cmp.Or(m.Metadata.Name, radiance.ModelName(path.Base(radiance.GatewayModel(m.ID))))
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
		slog.Warn("Chat reply interrupted", "conversation", c.ID, "error", failure)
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
		s.Publish(a.ID, "message", map[string]any{"conversationId": c.ID, "message": m})
	}
	if stopped {
		status = "stopped"
	}
	s.Publish(a.ID, "turn", map[string]string{"conversationId": c.ID, "turn": c.Turn, "status": status, "error": message, "title": c.Title})
	if (failure == nil || stopped) && last != nil {
		s.title(ctx, a.ID, c, last.Content)
	}
}

// failed says why a reply failed: one plain sentence for the thread to show beside Retry, then on
// the next line, when there is one, the reason as reported, which the thread keeps folded away.
func failed(err error) string {
	var refused *radiance.HTTPError
	errors.As(err, &refused)
	var ended *radiance.StreamError
	var held queue.HeldError
	switch {
	case errors.As(err, &ended) && ended.Upstream == "" && radiance.LoadFailure(ended.Code) != "":
		return ended.Error()
	case ended != nil && radiance.IsBillingError(0, ended.Message, ended.Code):
		return radiance.BillingErrorMessage
	case ended != nil:
		return cmp.Or(ended.Upstream, "Radiance") + " stopped this reply\n" + ended.Error()
	case errors.As(err, &held):
		return held.Error()
	case refused != nil && refused.Upstream == "" && radiance.LoadFailure(refused.Code) != "":
		return refused.Error()
	case errors.Is(err, context.Canceled):
		return "Studio stopped during this reply"
	case refused != nil && radiance.IsBillingError(refused.Status, refused.Message, refused.Code):
		return radiance.BillingErrorMessage
	case refused != nil && refused.Status == http.StatusBadGateway && refused.Upstream != "":
		return radiance.GatewayErrorMessage
	case refused != nil && (refused.Status == http.StatusTooManyRequests || refused.Status == http.StatusServiceUnavailable):
		return "The model is busy"
	case refused != nil && refused.Status == http.StatusBadRequest && tooLong.MatchString(refused.Message):
		return "Too long for this model"
	case refused != nil && refused.Message != "":
		return "The model could not reply\n" + radiance.Truncate(refused.Message, 300)
	case errors.Is(err, radiance.ErrEnded):
		if strings.Contains(err.Error(), "Cloud gateway") {
			return "Cloud gateway stopped this reply"
		}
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

// assistantArguments runs a call on the models the assistant named, as the person asked for, else
// on the person's picks: new images (not edits of references) on their image model and new videos
// and animations on their video model. Where the assistant gave no count it makes one result rather
// than the account's Image Count or the item's own.
func assistantArguments(name string, raw json.RawMessage, gen generation) json.RawMessage {
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil || args == nil {
		return raw
	}
	switch name {
	case "generate":
		delete(args, "repeat")
		// Some models write one model as "model", however often the tool refuses it.
		var one string
		if _, named := args["models"]; !named && json.Unmarshal(args["model"], &one) == nil && one != "" {
			args["models"], _ = json.Marshal([]string{one})
			delete(args, "model")
		}
		if _, named := args["models"]; named {
			break
		}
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
		if _, named := args["generation_model"]; !named && gen.Video != "" {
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
			out.WriteString("\n" + picked.kind + " run on " + radiance.CloudModelName(picked.id) + " (model ID " + picked.id + ") unless the person names another model.")
			continue
		}
		out.WriteString("\n" + picked.kind + " run on " + radiance.ModelName(picked.id) + " (model ID " + picked.id + ") unless the person names another model.")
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
		guides, err := s.guides(ctx, a, models, picked.id)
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
