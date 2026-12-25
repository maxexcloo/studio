package dream

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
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
			rows, err := tx.QueryContext(r.Context(), `SELECT d.chat_id,d.project_id FROM dream_chats d
				JOIN dream_projects p ON p.id=d.project_id AND NOT p.archived WHERE d.account_id=?`, a.ID)
			if err != nil {
				return err
			}
			attached, err := store.Collect(rows, func(rows *sql.Rows) (c attachedChat, err error) {
				return c, rows.Scan(&c.ChatID, &c.ProjectID)
			})
			if err != nil {
				return err
			}
			ids := make([]string, len(attached))
			for i, c := range attached {
				ids[i] = c.ChatID
			}
			// The chats' order, newest first, with their titles.
			chats, err := s.Chats.Conversations(r.Context(), tx, a.ID, ids)
			for _, c := range chats {
				i := slices.IndexFunc(attached, func(d attachedChat) bool { return d.ChatID == c.ID })
				list = append(list, attachedChat{ChatID: c.ID, ProjectID: attached[i].ProjectID, Title: c.Title})
			}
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
	ctx := s.Context
	if ctx == nil || ctx.Err() != nil {
		return
	}
	s.goTask(func() {
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM dream_chats WHERE account_id=? AND chat_id=?", account, deleted["id"])
			return err
		}); err != nil {
			slog.Error("Dream could not detach a deleted chat", "error", err)
		}
	})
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
		if err := tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM dream_projects WHERE account_id=? AND id=? AND NOT archived)`,
			a.ID, input.ProjectID).Scan(&found); err != nil {
			return err
		}
		chats, err := s.Chats.Conversations(r.Context(), tx, a.ID, []string{chat})
		if err != nil {
			return err
		}
		if !found || len(chats) == 0 {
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

// brief is what a chat attached to a project keeps to, as lines for Chat's system prompt:
// the project's brief, preferred LoRAs and limits. It is empty for a chat attached to none.
func (s *service) brief(ctx context.Context, account int64, chat string) (string, error) {
	var p project
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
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
	add("Use only these shapes", strings.Join(p.Constraints.Aspects, ", "))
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

// origin is what Dream knows of an item it made (its card's notes, why it was shown and its
// question) and of the project the item's origin belongs to, as lines for a writer.
func (s *service) origin(ctx context.Context, account int64, item, origin store.Media) []string {
	var parts []string
	if item.Origin == "dream" {
		var notes, reason, question string
		_ = s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx,
				`SELECT notes, reason, question FROM dream_cards WHERE account_id=?1 AND id IN (
				 SELECT d.card_id FROM dream_jobs d JOIN media m ON m.job_id=d.job_id WHERE m.id=?2
				 UNION SELECT card_id FROM dream_members WHERE media_id=?2) ORDER BY id DESC LIMIT 1`,
				account, item.ID,
			).Scan(&notes, &reason, &question)
		})
		for _, line := range [][2]string{{"Notes", notes}, {"Why shown", reason}, {"Question", question}} {
			if text := strings.Join(strings.Fields(line[1]), " "); text != "" {
				parts = append(parts, line[0]+": "+radiance.Truncate(text, 400))
			}
		}
	}
	if origin.Origin != "dream" || origin.OriginRef == "" {
		return parts
	}
	var name, description, styles, avoid string
	_ = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx,
			`SELECT name, description, styles, avoid FROM dream_projects WHERE account_id=? AND id=?`,
			account, origin.OriginRef,
		).Scan(&name, &description, &styles, &avoid)
	})
	if name = strings.TrimSpace(name); name != "" {
		parts = append(parts, "Dream project: "+radiance.Truncate(name, 140))
	} else if origin.OriginDetail != "" {
		parts = append(parts, "Dream project: "+radiance.Truncate(strings.TrimSpace(origin.OriginDetail), 140))
	}
	if d := strings.TrimSpace(description); d != "" {
		parts = append(parts, "Project brief: "+radiance.Line(d, 240))
	}
	if st := strings.TrimSpace(styles); st != "" {
		parts = append(parts, "Project art direction: "+radiance.Line(st, 180))
	}
	if av := strings.TrimSpace(avoid); av != "" {
		parts = append(parts, "Project avoid: "+radiance.Line(av, 140))
	}
	return parts
}
