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
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var embedded embed.FS

type Plugin struct{}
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
}

var errInput = errors.New("invalid Chat input")
var errImages = errors.New("choose up to 8 of your own images")
var errBlind = errors.New("this chat model cannot read images")
var errIdle = errors.New("no reply is running in this conversation")
var errStopped = errors.New("stopped by the user")
var errModel = errors.New("choose an available Radiance chat model")
var errRunning = errors.New("a reply is already running in this conversation")
var errUnavailable = errors.New("not available yet: no chat model can write suggestions without holding up other work")

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("unknown Chat settings")
	}
	if deps.Store == nil || deps.Radiance == nil || deps.Queue == nil {
		return plugin.Contribution{}, errors.New("Chat requires storage, Radiance and the generation queue")
	}
	s := &service{Services: deps, saved: savedSteps{items: map[savedKey]saved{}, writing: map[savedKey]bool{}}, recreating: map[string]bool{}, running: map[string]context.CancelCauseFunc{}}
	migrations, _ := fs.Sub(embedded, "migrations")
	return plugin.Contribution{
		Migrations: migrations, Init: s.initial, Tools: s.tools(),
		Events: []string{"conversation.changed", "conversation.deleted", "message", "messages.removed", "delta", "turn", "next-steps", "recreation"},
		Tasks:  []func(context.Context){s.shutdown},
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
			{Method: "POST", Path: "/conversations/{id}/messages", Handler: s.start},
			{Method: "PUT", Path: "/conversations/{id}/messages/{messageId}", Handler: s.resend},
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
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return radiance.Model{}, err
	}
	return chatModel(models, id)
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
	case errors.Is(err, sql.ErrNoRows):
		plugin.Problem(w, 404, "Chat record not found")
	case errors.Is(err, errModel), errors.Is(err, errGeneration), errors.Is(err, errInput), errors.Is(err, plugin.ErrToolArguments),
		errors.Is(err, library.ErrStyle), errors.Is(err, queue.ErrInvalidJob), errors.Is(err, queue.ErrReference), errors.Is(err, queue.ErrUnknownKind):
		plugin.Problem(w, 400, err.Error())
	case errors.Is(err, errImages), errors.Is(err, errBlind):
		plugin.JSON(w, 400, map[string]string{"error": err.Error(), "field": "images"})
	case errors.Is(err, queue.ErrDailyLimit):
		plugin.Problem(w, 429, err.Error())
	case errors.As(err, new(plugin.ToolError)):
		plugin.Problem(w, 400, err.Error())
	case errors.Is(err, errReply):
		plugin.Problem(w, 502, err.Error())
	case errors.Is(err, context.DeadlineExceeded):
		plugin.Problem(w, 504, "The chat model took too long to answer")
	case errors.Is(err, errRunning), errors.Is(err, errIdle):
		plugin.Problem(w, 409, err.Error())
	case errors.Is(err, errUnavailable):
		plugin.Problem(w, 503, err.Error())
	case errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess), errors.Is(err, queue.ErrAdapterAccess):
		plugin.Problem(w, 403, err.Error())
	default:
		if errors.As(err, new(*radiance.HTTPError)) {
			plugin.Upstream(w, err)
		} else {
			plugin.Internal(w, err)
		}
	}
	return false
}

func (s *service) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	models, err := s.Radiance.Catalogue(r.Context(), s.Store, a)
	if !respond(w, err) {
		return
	}
	list := []json.RawMessage{}
	for _, m := range models {
		if m.Capabilities.Chat {
			list = append(list, m.Card)
		}
	}
	plugin.JSON(w, 200, map[string]any{"data": list})
}

func (s *service) finish(ctx context.Context, a store.Account, c Conversation, last *Message, failure error) {
	// A stopped turn leaves the conversation idle, its partial reply saved.
	stopped := failure != nil && errors.Is(context.Cause(ctx), errStopped)
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	status, message := "idle", ""
	if failure != nil && !stopped {
		status, message = "failed", "Studio could not finish this reply"
		if errors.Is(failure, context.Canceled) {
			message = "Studio stopped during this reply"
		}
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
