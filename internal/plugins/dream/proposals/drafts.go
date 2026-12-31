package proposals

import (
	"cmp"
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
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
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
		key, fallback, instruction := "brief", fmt.Sprintf("%d results missed the brief", len(m.ids)), missed(m.project, m.notes)
		if m.kept {
			key, fallback, instruction = "kept", fmt.Sprintf("%d results you liked share something the brief leaves out", len(m.ids)), kept(m.project, m.notes)
		}
		if before := declined[m.project.ID]; len(before) > 0 {
			instruction += "\nEdits they declined before; propose nothing like them:\n- " + strings.Join(before, "\n- ")
		}
		reply, err := askDraft(ctx, s, a, instruction, []wire.Project{m.project}, func(reply *struct {
			Skip             bool
			Field, Text, Why string
		}, unwanted func(...string) string) string {
			if reply.Skip {
				return ""
			}
			reply.Field = strings.ToLower(strings.TrimSpace(reply.Field))
			reply.Text = strings.TrimSpace(reply.Text)
			limit := 2048
			switch reply.Field {
			case "description":
				limit = wire.MaxDescription
			case "styles", "avoid":
			default:
				return `Set "field" to "description", "styles" or "avoid", or reply {"skip":true}.`
			}
			if reply.Text == "" || len(reply.Text) > limit {
				return `Your reply had no usable "text".`
			}
			if reply.Field == "avoid" {
				return ""
			}
			return unwanted(reply.Text)
		})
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
		instruction := prompts.Lines("These are prompts of results a person liked in one chat. Write a Dream project that carries the chat on: a brief for new images of what they liked there. "+broadly+" If the prompts share no clear theme, or the theme matches an existing project ("+strings.Join(names, ", ")+")"+unlikeClause(taken)+", reply {\"skip\":true}.",
			prompts.JSON(`{`+newProject+`}`),
			whySpelling, prompts.Data("the chat's title, instructions and prompts below")) +
			"\nChat: " + chat.title + "\nIts standing instructions: " + chat.instructions + "\nPrompts of results they liked:\n- " + strings.Join(chat.prompts, "\n- ")
		reply, err := askDraft(ctx, s, a, instruction, nil, func(reply *struct {
			Skip                                  bool
			Name, Description, Styles, Scope, Why string
			Examples                              []string
		}, unwanted func(...string) string) string {
			if reply.Skip {
				return ""
			}
			return cmp.Or(checkNewProject(reply.Name, reply.Description, reply.Styles, reply.Examples, names), unwanted(reply.Name, reply.Description, reply.Styles))
		})
		if err != nil && !errors.Is(err, asking.ErrUnusable) {
			return out, err
		}
		draft := wire.ProjectInput{Name: reply.Name, Brief: wire.Brief{Description: reply.Description, Styles: reply.Styles}, Enabled: true}
		// A brief that can't hold five different pictures is too narrow to suggest.
		if pictures := examples(reply.Examples); err == nil && !reply.Skip && pictures != nil && draft.Valid() && !slices.Contains(names, strings.ToLower(draft.Name)) {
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
	var list strings.Builder
	for i, item := range liked {
		fmt.Fprintf(&list, "%d. %s\n", i+1, strings.ReplaceAll(core.TrimPrompt(item.prompt), "\n", " "))
	}
	instruction := "These are prompts of images a person liked, numbered. Only if there is a strong, genuinely recurring theme across at least four of them that is clearly distinct from existing projects (" +
		strings.Join(names, ", ") + ")" + unlikeClause(taken) + ", propose at most one new project; otherwise return {\"projects\":[]}. " + broadly + " " +
		prompts.JSON(`{"projects": [{`+newProject+`, "results": [<numbers>]}]}`) +
		"\n" + whySpelling + " " + prompts.Data("the prompts") + "\n" + list.String()
	reply, err := askDraft(ctx, s, a, instruction, nil, func(reply *struct {
		Projects []struct {
			Name, Description, Styles, Scope, Why string
			Examples                              []string
			Results                               []int
		}
	}, unwanted func(...string) string) string {
		if len(reply.Projects) == 0 {
			return ""
		}
		idea := reply.Projects[0]
		if problem := cmp.Or(checkNewProject(idea.Name, idea.Description, idea.Styles, idea.Examples, names), unwanted(idea.Name, idea.Description, idea.Styles)); problem != "" {
			return problem
		}
		var seen []int
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(seen, n) {
				seen = append(seen, n)
			}
		}
		if len(seen) < 4 {
			return `List at least four distinct prompt numbers in "results", or reply {"projects":[]}.`
		}
		return ""
	})
	if errors.Is(err, asking.ErrUnusable) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	for _, idea := range reply.Projects[:min(1, len(reply.Projects))] {
		var evidence []int64
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(evidence, liked[n-1].id) {
				evidence = append(evidence, liked[n-1].id)
			}
		}
		draft := wire.ProjectInput{Name: idea.Name, Brief: wire.Brief{Description: idea.Description, Styles: idea.Styles}, Enabled: true}
		pictures := examples(idea.Examples)
		if len(evidence) < 4 || pictures == nil || !draft.Valid() || slices.Contains(names, strings.ToLower(draft.Name)) {
			continue
		}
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

// unlikeClause names declined or pending project suggestions to stay distinct from.
func unlikeClause(taken []string) string {
	if len(taken) == 0 {
		return ""
	}
	return " and unlike these suggestions they declined or still have waiting (" + strings.Join(taken, "; ") + ")"
}

// whySpelling keeps a proposal's brief in the spelling of generation prompts and its reason in the
// person's.
const whySpelling = "Write the brief's fields in American English and \"why\" in Australian English."

// askDraft has the assistant model answer a proposal's instruction in a JSON object, read into T and
// checked by check (asking.Write), which is given what refuses the words of a brief that name what the account
// never wants (taste.Unwanted), but for what the projects it starts from say already.
func askDraft[T any](ctx context.Context, s *Service, a accounts.Account, instruction string, from []wire.Project, check func(reply *T, unwanted func(brief ...string) string) string) (T, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return *new(T), choosing.ErrNoModel
	}
	steering, err := s.Taste().Steering(ctx, a.ID, "dream")
	if err != nil {
		return *new(T), err
	}
	never := allowing(steering, from).Phrases()
	instruction = prompts.Lines(taste.Never(never), instruction)
	ctx = asking.WithJob(ctx, "dream-proposal")
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return *new(T), err
	}
	return asking.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.writer.WriterReply(ctx, a, models, messages)
	}, func(reply *T) string {
		return check(reply, func(brief ...string) string { return taste.Unwanted(strings.Join(brief, "\n"), never) })
	})
}

// allowing is the steering without what the projects a suggestion starts from name already.
func allowing(steering taste.Steering, from []wire.Project) taste.Steering {
	for _, p := range from {
		steering = steering.Allowing(p.Name, p.Brief.Description, p.Brief.Styles)
	}
	return steering
}

const briefEdit = `{"field": "description|styles|avoid", "text": "<the updated field>", "why": "<one short line>"}`

// missed asks for a brief edit from the notes on why a project's recent results missed it.
func missed(p wire.Project, notes []string) string {
	return prompts.Lines("Several recent results of a Dream project missed its brief. Only if the miss notes reveal a clear, recurring gap in the brief itself, make the smallest targeted edit to one field (preserving the person's intent and voice). If the misses are unrelated model hiccups rather than a brief issue, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and notes below")) +
		"\n" + strings.Join(p.Brief.Lines(), "\n") +
		"\nWhy recent results missed:\n- " + strings.Join(notes, "\n- ")
}

// kept asks for a brief edit towards what the project's results they liked share.
func kept(p wire.Project, liked []string) string {
	return prompts.Lines("These are prompts of a Dream project's recent results that the person liked. Only if they share a clear, recurring quality the brief does not already ask for, make the smallest targeted edit to one field (preserving the person's intent and voice) so new results lean that way. If the brief already covers what they share, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and prompts below")) +
		"\n" + strings.Join(p.Brief.Lines(), "\n") +
		"\nPrompts of results they liked:\n- " + strings.Join(liked, "\n- ")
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
