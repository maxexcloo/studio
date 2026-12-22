package dream

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/store"
)

// attachedChat is a chat attached to a project: Chat keeps its replies to the project's brief,
// and the project's ideas draw on the results liked in it.
type attachedChat struct {
	ChatID    string `json:"chatId"`
	ProjectID int64  `json:"projectId"`
	Title     string `json:"title"`
}

// chats lists the account's attached chats, newest chat first; none while Chat is off.
func (s *service) chats(w http.ResponseWriter, r *http.Request, a store.Account) {
	list := []attachedChat{}
	var err error
	if s.Enabled("chat") {
		err = s.Store.Read(r.Context(), func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(r.Context(), `SELECT d.chat_id,d.project_id,c.title FROM dream_chats d
				JOIN chat_conversations c ON c.account_id=d.account_id AND c.id=d.chat_id
				JOIN dream_projects p ON p.id=d.project_id AND NOT p.archived
				WHERE d.account_id=? ORDER BY c.updated_at DESC`, a.ID)
			if err != nil {
				return err
			}
			list, err = store.Collect(rows, func(rows *sql.Rows) (c attachedChat, err error) {
				return c, rows.Scan(&c.ChatID, &c.ProjectID, &c.Title)
			})
			return err
		})
	}
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string][]attachedChat{"chats": list})
	}
}

// chatDeleted detaches a deleted chat from its project, off the publisher's path.
func (s *service) chatDeleted(account int64, payload any) {
	deleted, _ := payload.(map[string]string)
	go func() {
		if err := s.Store.Write(s.Context, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(s.Context, "DELETE FROM dream_chats WHERE account_id=? AND chat_id=?", account, deleted["id"])
			return err
		}); err != nil {
			slog.Error("Dream could not detach a deleted chat", "error", err)
		}
	}()
}

// attachChat attaches one of the account's chats to one of its projects, moving it from any other.
func (s *service) attachChat(w http.ResponseWriter, r *http.Request, a store.Account) {
	var input struct {
		ProjectID int64 `json:"projectId"`
	}
	if !s.Enabled("chat") {
		replyError(w, sql.ErrNoRows)
		return
	}
	if !plugin.Decode(w, r, &input) {
		return
	}
	chat := r.PathValue("chat")
	err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		var found bool
		if err := tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM chat_conversations WHERE account_id=?1 AND id=?2)
			AND EXISTS(SELECT 1 FROM dream_projects WHERE account_id=?1 AND id=?3 AND NOT archived)`, a.ID, chat, input.ProjectID).Scan(&found); err != nil {
			return err
		}
		if !found {
			return sql.ErrNoRows
		}
		return attach(r.Context(), tx, a.ID, chat, input.ProjectID)
	})
	if replyError(w, err) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func attach(ctx context.Context, tx *sql.Tx, account int64, chat string, project int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_chats(account_id,chat_id,project_id) VALUES (?,?,?)
		ON CONFLICT(account_id,chat_id) DO UPDATE SET project_id=excluded.project_id`, account, chat, project)
	return err
}

func (s *service) detachChat(w http.ResponseWriter, r *http.Request, a store.Account) {
	err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(r.Context(), "DELETE FROM dream_chats WHERE account_id=? AND chat_id=?", a.ID, r.PathValue("chat"))
		return err
	})
	if replyError(w, err) {
		w.WriteHeader(http.StatusNoContent)
	}
}

// ChatBrief is what a chat attached to a project keeps to, as lines for Chat's system prompt:
// the project's brief, preferred LoRAs and limits. It is empty for a chat attached to none.
func ChatBrief(ctx context.Context, db *store.Store, account int64, chat string) (string, error) {
	var p project
	err := db.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = scanProject(tx.QueryRowContext(ctx, "SELECT "+projectFields+projectCounts+` FROM dream_chats d
			JOIN dream_projects p ON p.id=d.project_id AND NOT p.archived WHERE d.account_id=? AND d.chat_id=?`, account, chat))
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	lines := append([]string{"This chat belongs to the person's project " + p.Name + ". Keep every generation to its brief unless they ask otherwise:"}, p.Brief.lines()...)
	add := func(label, value string) {
		if value != "" {
			lines = append(lines, label+": "+value)
		}
	}
	add("Preferred LoRAs, best first", strings.Join(p.Brief.LoRAs, ", "))
	add("Use only these models", strings.Join(p.Constraints.Models, ", "))
	add("Use only these aspect ratios", strings.Join(p.Constraints.Aspects, ", "))
	add("Use only these image sizes", strings.Join(p.Constraints.Resolutions.Image, ", "))
	add("Use only these video sizes", strings.Join(p.Constraints.Resolutions.Video, ", "))
	if p.Constraints.NoLoRAs {
		lines = append(lines, "Use no LoRAs.")
	} else {
		add("Use only these LoRAs", strings.Join(p.Constraints.LoRAs, ", "))
	}
	return strings.Join(lines, "\n") + "\n\n", nil
}

// chatLikes are the latest results liked in a project's attached chats, for its ideas to build on.
func chatLikes(ctx context.Context, tx *sql.Tx, account, project int64) ([]taste.Liked, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,prompt,caption FROM media WHERE account_id=?1 AND origin='chat' AND verdict='star'
		AND deleted_at IS NULL AND prompt<>'' AND origin_ref IN (SELECT chat_id FROM dream_chats WHERE account_id=?1 AND project_id=?2)
		ORDER BY id DESC LIMIT 4`, account, project)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (l taste.Liked, err error) { return l, rows.Scan(&l.ID, &l.Prompt, &l.Caption) })
}
