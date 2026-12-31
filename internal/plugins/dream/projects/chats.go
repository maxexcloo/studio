package projects

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// ListChats lists the account's attached chats, newest chat first; none while Chat is off.
func (s *Service) ListChats(ctx context.Context, a accounts.Account, _ plugin.None) (wire.AttachedChats, error) {
	list := []wire.AttachedChat{}
	var err error
	if s.Enabled("chat") {
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, `SELECT d.chat_id,d.project_id FROM dream_chats d
				JOIN dream_projects p ON p.id=d.project_id AND NOT p.archived WHERE d.account_id=?`, a.ID)
			if err != nil {
				return err
			}
			attached, err := database.Collect(rows, func(rows *sql.Rows) (c wire.AttachedChat, err error) {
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
			chats, err := s.Chats().Conversations(ctx, tx, a.ID, ids)
			for _, c := range chats {
				i := slices.IndexFunc(attached, func(d wire.AttachedChat) bool { return d.ChatID == c.ID })
				list = append(list, wire.AttachedChat{ChatID: c.ID, ProjectID: attached[i].ProjectID, Title: c.Title})
			}
			return err
		})
	}
	return wire.AttachedChats{Chats: list}, err
}

// ChatDeleted detaches a deleted chat from its project, off the publisher's path.
func (s *Service) ChatDeleted(account int64, payload any) {
	deleted := payload.(events.Removed)
	ctx := s.Context
	if ctx == nil || ctx.Err() != nil {
		return
	}
	s.GoTask(func() {
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM dream_chats WHERE account_id=? AND chat_id=?", account, deleted.ID)
			return err
		}); err != nil {
			slog.Error("Dream could not detach a deleted chat", "error", err)
		}
	})
}

// AttachChat attaches one of the account's chats to one of its projects, moving it from any other.
func (s *Service) AttachChat(ctx context.Context, a accounts.Account, in wire.ChatAttachment) (plugin.None, error) {
	if !s.Enabled("chat") {
		return plugin.None{}, sql.ErrNoRows
	}
	return plugin.None{}, s.Store.Write(ctx, func(tx *sql.Tx) error {
		var found bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_projects WHERE account_id=? AND id=? AND NOT archived)`,
			a.ID, in.ProjectID).Scan(&found); err != nil {
			return err
		}
		chats, err := s.Chats().Conversations(ctx, tx, a.ID, []string{in.Chat})
		if err != nil {
			return err
		}
		if !found || len(chats) == 0 {
			return sql.ErrNoRows
		}
		return Attach(ctx, tx, a.ID, in.Chat, in.ProjectID)
	})
}

func Attach(ctx context.Context, tx *sql.Tx, account int64, chat string, project int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_chats(account_id,chat_id,project_id) VALUES (?,?,?)
		ON CONFLICT(account_id,chat_id) DO UPDATE SET project_id=excluded.project_id`, account, chat, project)
	return err
}

func (s *Service) DetachChat(ctx context.Context, a accounts.Account, in wire.ChatNamed) (plugin.None, error) {
	return plugin.None{}, s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM dream_chats WHERE account_id=? AND chat_id=?", a.ID, in.Chat)
		return err
	})
}

// Brief is what a chat attached to a project keeps to, as lines for Chat's system prompt:
// the project's brief, people, preferred LoRAs and limits. It is empty for a chat attached to none.
func (s *Service) Brief(ctx context.Context, account int64, chat string) (string, error) {
	var p wire.Project
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = ScanProject(tx.QueryRowContext(ctx, "SELECT "+ProjectFields+ProjectCounts+` FROM dream_chats d
			JOIN dream_projects p ON p.id=d.project_id AND NOT p.archived WHERE d.account_id=? AND d.chat_id=?`, account, chat))
		if err == nil {
			p.Brief.Cast, err = CastLines(ctx, tx, account, p.Cast)
		}
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	lines := append([]string{"This chat belongs to the person's project " + p.Name + ". Keep every generation to its brief unless they ask otherwise:"}, p.Brief.Lines()...)
	add := func(label, value string) {
		if value != "" {
			lines = append(lines, label+": "+value)
		}
	}
	if len(p.Cast.Characters) > 0 {
		lines = append(lines, "To show a named person, pass their name as the generation's character.")
	}
	add("Preferred LoRAs, best first", strings.Join(p.Brief.LoRAs, ", "))
	add("Recipes to run it on, by name", strings.Join(p.Constraints.Recipes, ", "))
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

// ChatLikes are the latest results liked in a project's attached chats, for its ideas to build on.
func ChatLikes(ctx context.Context, tx *sql.Tx, account, project int64) ([]taste.Liked, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,prompt,caption FROM media WHERE account_id=?1 AND origin='chat' AND verdict='star'
		AND deleted_at IS NULL AND prompt<>'' AND origin_ref IN (SELECT chat_id FROM dream_chats WHERE account_id=?1 AND project_id=?2)
		ORDER BY id DESC LIMIT 4`, account, project)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (l taste.Liked, err error) { return l, rows.Scan(&l.ID, &l.Prompt, &l.Caption) })
}

// Origin is what Dream knows of an item it made (why it was shown and its question) and of the
// project the item's origin belongs to, as lines for a writer.
func (s *Service) Origin(ctx context.Context, account int64, item, origin items.Media) []string {
	var parts []string
	if item.Origin == "dream" {
		var reason, question string
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx,
				`SELECT reason, question FROM dream_cards WHERE account_id=?1 AND id IN (
				 SELECT d.card_id FROM dream_jobs d JOIN media m ON m.job_id=d.job_id WHERE m.id=?2
				 UNION SELECT card_id FROM dream_members WHERE media_id=?2) ORDER BY id DESC LIMIT 1`,
				account, item.ID,
			).Scan(&reason, &question)
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
			slog.Warn("read why Dream showed an item", "item", item.ID, "error", err)
		}
		for _, line := range [][2]string{{"Why shown", reason}, {"Question", question}} {
			if text := strings.Join(strings.Fields(line[1]), " "); text != "" {
				parts = append(parts, line[0]+": "+text)
			}
		}
	}
	if origin.Origin != "dream" || origin.OriginRef == "" {
		return parts
	}
	var name, description, styles, avoid string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx,
			`SELECT name, description, styles, avoid FROM dream_projects WHERE account_id=? AND id=?`,
			account, origin.OriginRef,
		).Scan(&name, &description, &styles, &avoid)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
		slog.Warn("read an item's Dream project", "item", item.ID, "project", origin.OriginRef, "error", err)
	}
	if name = strings.TrimSpace(name); name != "" {
		parts = append(parts, "Dream project: "+name)
	} else if origin.OriginDetail != "" {
		parts = append(parts, "Dream project: "+strings.TrimSpace(origin.OriginDetail))
	}
	if d := strings.TrimSpace(description); d != "" {
		parts = append(parts, "Project brief: "+strings.Join(strings.Fields(d), " "))
	}
	if st := strings.TrimSpace(styles); st != "" {
		parts = append(parts, "Project art direction: "+strings.Join(strings.Fields(st), " "))
	}
	if av := strings.TrimSpace(avoid); av != "" {
		parts = append(parts, "Project avoid: "+strings.Join(strings.Fields(av), " "))
	}
	return parts
}
