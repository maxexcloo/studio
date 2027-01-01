package proposals

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/wording"
)

// drafts are the proposals the account's text model writes, checked against its projects (overlaps),
// with those written before one failed.
func (s *Service) drafts(ctx context.Context, a accounts.Account) ([]wire.Proposal, error) {
	written, err := s.writeDrafts(ctx, a)
	checked, failed := s.overlaps(ctx, a, written)
	return checked, errors.Join(err, failed)
}

// writeDrafts writes the proposals the account's text model makes: brief edits for projects whose
// reviewed results keep missing, and new projects from themes recurring in liked results.
func (s *Service) writeDrafts(ctx context.Context, a accounts.Account) ([]wire.Proposal, error) {
	// A brief edit to ask for: from results that missed the brief, or from those kept.
	type miss struct {
		project wire.Project
		notes   []string
		ids     []int64
		kept    bool
	}
	var misses []miss
	var chat struct {
		id, title, instructions string
		ids                     []int64
		prompts                 []string
	}
	type like struct {
		id     int64
		prompt string
	}
	var liked []like
	var names []string
	// What they declined lately, with any reason given, and the new projects still waiting: the
	// declined brief edits by project, and the new projects by name.
	declined, taken := map[int64][]string{}, []string{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		past, err := tx.QueryContext(ctx, `SELECT kind,coalesce(project_id,0),title,why,reason FROM dream_proposals
			WHERE account_id=? AND (kind='project' AND status IN ('pending','dismissed') OR kind='brief' AND status='dismissed')
			ORDER BY id DESC LIMIT ?`, a.ID, shownDeclined)
		if err != nil {
			return err
		}
		if _, err := database.Collect(past, func(rows *sql.Rows) (none struct{}, err error) {
			var kind, title, why, reason string
			var project int64
			if err := rows.Scan(&kind, &project, &title, &why, &reason); err != nil {
				return none, err
			}
			if reason != "" {
				reason = " (declined: " + reason + ")"
			}
			if kind == "project" {
				taken = append(taken, title+reason)
			} else {
				declined[project] = append(declined[project], why+reason)
			}
			return none, nil
		}); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+projects.ProjectFields+projects.ProjectCounts+` FROM dream_projects p
			WHERE p.account_id=? ORDER BY p.id`, a.ID)
		if err != nil {
			return err
		}
		known, err := database.Collect(rows, func(rows *sql.Rows) (wire.Project, error) { return projects.ScanProject(rows) })
		if err != nil {
			return err
		}
		for _, p := range known {
			// An archived project is a theme they have had, so it isn't suggested as new.
			names = append(names, strings.ToLower(p.Name))
			if p.Archived || !p.Enabled {
				continue
			}
			m := miss{project: p}
			notes, err := tx.QueryContext(ctx, `SELECT media_id,ai_note FROM (
				SELECT m.media_id,m.ai_note,m.ai_score FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				WHERE c.account_id=? AND c.project_id=? AND m.ai_score IS NOT NULL ORDER BY c.id DESC LIMIT 12
			) WHERE ai_score<=?`, a.ID, p.ID, MissScore)
			if err != nil {
				return err
			}
			if _, err := database.Collect(notes, func(rows *sql.Rows) (none struct{}, err error) {
				var id int64
				var note string
				err = rows.Scan(&id, &note)
				m.ids, m.notes = append(m.ids, id), append(m.notes, note)
				return none, err
			}); err != nil {
				return err
			}
			if len(m.ids) >= missLeast {
				misses = append(misses, m)
			}
			kept := miss{project: p, kept: true}
			if kept.ids, kept.notes, err = pairs(ctx, tx, `SELECT x.id,x.prompt FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
				JOIN media x ON x.id=m.media_id AND x.deleted_at IS NULL AND x.prompt<>''
				WHERE c.account_id=? AND c.project_id=? AND m.choice='like' AND c.decided_by='you' AND c.decided_at>?
				ORDER BY c.decided_at DESC LIMIT 12`, a.ID, p.ID, time.Now().Add(-snooze).UnixMilli()); err != nil {
				return err
			}
			if len(kept.ids) >= keptLeast {
				misses = append(misses, kept)
			}
		}
		if s.Enabled("chat") {
			// The chat with the latest liked result that is attached to no project and was not suggested lately.
			rows, err := tx.QueryContext(ctx, `SELECT x.origin_ref FROM media x
				WHERE x.account_id=?1 AND x.origin='chat' AND x.verdict='star' AND x.deleted_at IS NULL AND x.prompt<>''
				AND NOT EXISTS(SELECT 1 FROM dream_chats d WHERE d.account_id=?1 AND d.chat_id=x.origin_ref)
				AND NOT EXISTS(SELECT 1 FROM dream_proposals q WHERE q.account_id=?1 AND q.key='chat:'||x.origin_ref
					AND (q.status<>'dismissed' OR q.decided_at>?2))
				GROUP BY x.origin_ref HAVING count(*)>=?3 ORDER BY max(x.id) DESC`,
				a.ID, time.Now().Add(-snooze).UnixMilli(), chatLeast)
			if err != nil {
				return err
			}
			candidates, err := database.Collect(rows, func(rows *sql.Rows) (id string, err error) { return id, rows.Scan(&id) })
			if err != nil {
				return err
			}
			chats, err := s.Chats().Conversations(ctx, tx, a.ID, candidates)
			if err != nil {
				return err
			}
			// A deleted chat's results keep its ID; the first candidate still a chat is the latest.
			for _, id := range candidates {
				if i := slices.IndexFunc(chats, func(c domains.Conversation) bool { return c.ID == id }); i >= 0 {
					chat.id, chat.title, chat.instructions = id, chats[i].Title, chats[i].Instructions
					break
				}
			}
			if chat.id != "" {
				if chat.ids, chat.prompts, err = pairs(ctx, tx, `SELECT id,prompt FROM media WHERE account_id=? AND origin='chat' AND origin_ref=?
					AND verdict='star' AND deleted_at IS NULL AND prompt<>'' ORDER BY id DESC LIMIT 12`, a.ID, chat.id); err != nil {
					return err
				}
			}
		}
		likes, err := tx.QueryContext(ctx, `SELECT id,prompt FROM media WHERE account_id=? AND verdict='star' AND deleted_at IS NULL
			AND prompt!='' ORDER BY id DESC LIMIT 40`, a.ID)
		if err != nil {
			return err
		}
		liked, err = database.Collect(likes, func(rows *sql.Rows) (l like, err error) { return l, rows.Scan(&l.id, &l.prompt) })
		return err
	})
	if err != nil {
		return nil, err
	}
	var out []wire.Proposal
	for _, m := range misses {
		key, fallback := "brief", fmt.Sprintf("%d results missed the brief", len(m.ids))
		if m.kept {
			key, fallback = "kept", fmt.Sprintf("%d results you liked share something the brief leaves out", len(m.ids))
		}
		by, err := s.briefs(ctx, a, m.project)
		if err != nil {
			return out, err
		}
		reply, err := by.Edit(ctx, m.project.Brief.Lines(), m.notes, m.kept, declined[m.project.ID])
		if errors.Is(err, asking.ErrUnusable) {
			continue
		}
		if err != nil {
			return out, err
		}
		if reply.Skip {
			continue
		}
		draft := m.project.Input()
		draft.Version = m.project.Version
		switch reply.Field {
		case "description":
			draft.Brief.Description = reply.Text
		case "styles":
			draft.Brief.Styles = reply.Text
		case "avoid":
			draft.Brief.Avoid = reply.Text
		default:
			continue
		}
		id := m.project.ID
		out = append(out, wire.Proposal{By: "dream", Kind: "brief", Key: key + ":" + strconv.FormatInt(id, 10) + ":" + reply.Field,
			Title: "Edit the Brief of " + m.project.Name, Why: truncateWhy(reply.Why, fallback),
			ProjectID: &id, Draft: draft, Evidence: m.ids[:min(len(m.ids), 6)]})
	}
	if len(chat.ids) >= chatLeast {
		by, err := s.briefs(ctx, a)
		if err != nil {
			return out, err
		}
		reply, err := by.FromChat(ctx, chat.title, chat.instructions, chat.prompts, names, taken)
		if err != nil && !errors.Is(err, asking.ErrUnusable) {
			return out, err
		}
		draft := wire.ProjectInput{Name: reply.Name, Brief: wire.Brief{Description: reply.Description, Styles: reply.Styles}, Enabled: true}
		// A brief that can't hold five different pictures is too narrow to suggest.
		if pictures := suggesting.Examples(reply.Examples); err == nil && !reply.Skip && pictures != nil && draft.Valid() && !slices.Contains(names, strings.ToLower(draft.Name)) {
			out = append(out, wire.Proposal{By: "dream", Kind: "project", Key: "chat:" + chat.id, Title: draft.Name,
				Why: truncateWhy(reply.Why, fmt.Sprintf("From %d results you liked in the chat %s", len(chat.ids), chat.title)), Draft: draft, Evidence: chat.ids[:min(len(chat.ids), 6)],
				Examples: pictures, Scope: wording.Truncate(strings.TrimSpace(reply.Scope), 200)})
		}
	}
	browsed, err := s.fromBrowsing(ctx, a, names, taken)
	if err != nil {
		return out, err
	}
	out = append(out, browsed...)
	if len(liked) < likesLeast {
		return out, nil
	}
	var list []string
	for _, item := range liked {
		list = append(list, strings.ReplaceAll(core.TrimPrompt(item.prompt), "\n", " "))
	}
	by, err := s.briefs(ctx, a)
	if err != nil {
		return out, err
	}
	idea, err := by.FromLikes(ctx, list, names, taken)
	if errors.Is(err, asking.ErrUnusable) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if idea.Skip {
		return out, nil
	}
	var evidence []int64
	for _, n := range idea.Results {
		evidence = append(evidence, liked[n-1].id)
	}
	draft := wire.ProjectInput{Name: idea.Name, Brief: wire.Brief{Description: idea.Description, Styles: idea.Styles}, Enabled: true}
	if pictures := suggesting.Examples(idea.Examples); pictures != nil && draft.Valid() {
		out = append(out, wire.Proposal{By: "dream", Kind: "project", Key: "project:" + strings.ToLower(draft.Name), Title: draft.Name,
			Why: truncateWhy(idea.Why, fmt.Sprintf("A theme in %d images you liked", len(evidence))), Draft: draft, Evidence: evidence,
			Examples: pictures, Scope: wording.Truncate(strings.TrimSpace(idea.Scope), 200)})
	}
	return out, nil
}

func truncateWhy(text, fallback string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return fallback
	}
	return wording.Truncate(text, 160)
}

// briefs has the assistant model write what a proposal suggests, free of what the account never wants
// (taste.Unwanted) but for what the projects it starts from say already.
func (s *Service) briefs(ctx context.Context, a accounts.Account, from ...wire.Project) (suggesting.Briefs, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return suggesting.Briefs{}, choosing.ErrNoModel
	}
	steering, err := s.Taste().Steering(ctx, a.ID, "dream")
	if err != nil {
		return suggesting.Briefs{}, err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return suggesting.Briefs{}, err
	}
	return suggesting.Briefs{Ask: s.writer.Ask(a, models), Never: allowing(steering, from).Phrases(), LongestDescription: wire.MaxDescription,
		Valid: func(name, description, styles string) bool {
			draft := wire.ProjectInput{Name: name, Brief: wire.Brief{Description: description, Styles: styles}, Enabled: true}
			return draft.Valid()
		}}, nil
}

// allowing is the steering without what the projects a suggestion starts from name already.
func allowing(steering taste.Steering, from []wire.Project) taste.Steering {
	for _, p := range from {
		steering = steering.Allowing(p.Name, p.Brief.Description, p.Brief.Styles)
	}
	return steering
}

// pairs reads a query's rows of a result and a line about it.
func pairs(ctx context.Context, tx *sql.Tx, query string, args ...any) (ids []int64, lines []string, err error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, nil, err
	}
	_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var id int64
		var line string
		err = rows.Scan(&id, &line)
		ids, lines = append(ids, id), append(lines, strings.ReplaceAll(core.TrimPrompt(line), "\n", " "))
		return none, err
	})
	return ids, lines, err
}
