package dream

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type brief struct {
	Description string `json:"description"`
	Styles      string `json:"styles,omitempty"`
	Avoid       string `json:"avoid,omitempty"`
}

type project struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Brief    brief  `json:"brief"`
	Enabled  bool   `json:"enabled"`
	Archived bool   `json:"archived"`
	Version  int64  `json:"version"`
	Cards    int    `json:"cards"`
}

type projectInput struct {
	Name    string `json:"name"`
	Brief   brief  `json:"brief"`
	Enabled bool   `json:"enabled"`
	Version int64  `json:"version,omitempty"`
}

func (f *projectInput) valid() bool {
	f.Name = strings.TrimSpace(f.Name)
	f.Brief.Description = strings.TrimSpace(f.Brief.Description)
	f.Brief.Styles = strings.TrimSpace(f.Brief.Styles)
	f.Brief.Avoid = strings.TrimSpace(f.Brief.Avoid)
	return f.Name != "" && utf8.RuneCountInString(f.Name) <= 100 && f.Brief.Description != "" &&
		len(f.Brief.Description) <= 8192 && len(f.Brief.Styles) <= 2048 && len(f.Brief.Avoid) <= 2048
}

const projectFields = "p.id,p.name,p.description,p.styles,p.avoid,p.enabled,p.archived,p.version"

func scanProject(row interface{ Scan(...any) error }) (project, error) {
	var p project
	err := row.Scan(&p.ID, &p.Name, &p.Brief.Description, &p.Brief.Styles,
		&p.Brief.Avoid, &p.Enabled, &p.Archived, &p.Version, &p.Cards)
	return p, err
}

func getProject(ctx context.Context, tx *sql.Tx, account, id int64) (project, error) {
	return scanProject(tx.QueryRowContext(ctx, "SELECT "+projectFields+`,
		(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id)
		FROM dream_projects p WHERE p.account_id=? AND p.id=?`, account, id))
}

func enabledProject(ctx context.Context, tx *sql.Tx, account int64, index int) (project, error) {
	p, err := scanProject(tx.QueryRowContext(ctx, "SELECT "+projectFields+`,0 FROM dream_projects p
		WHERE p.account_id=?1 AND p.enabled AND NOT p.archived ORDER BY p.id LIMIT 1 OFFSET
		(SELECT ?2 % max(count(*),1) FROM dream_projects WHERE account_id=?1 AND enabled AND NOT archived)`, account, index))
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return p, err
}

func (s *service) projects(w http.ResponseWriter, r *http.Request, a store.Account) {
	list, err := s.listProjects(r.Context(), a.ID, r.URL.Query().Get("archived") == "true")
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"projects": list})
	}
}

func (s *service) listProjects(ctx context.Context, account int64, archived bool) ([]project, error) {
	list := []project{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+projectFields+`,
			(SELECT count(*) FROM dream_cards c WHERE c.account_id=p.account_id AND c.project_id=p.id)
			FROM dream_projects p WHERE p.account_id=? AND p.archived=? ORDER BY p.id`,
			account, archived)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanProject(rows)
			if err != nil {
				return err
			}
			list = append(list, p)
		}
		return rows.Err()
	})
	return list, err
}

func (s *service) project(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var target project
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		target, err = getProject(ctx, tx, a.ID, id)
		return err
	})
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, target)
	}
}

func (s *service) createProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.saveProject(w, r, a, 0)
}

func (s *service) editProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if ok {
		s.saveProject(w, r, a, id)
	}
}

func (s *service) saveProject(w http.ResponseWriter, r *http.Request, a store.Account, id int64) {
	var input projectInput
	if !plugin.Decode(w, r, &input) {
		return
	}
	p, err := s.storeProject(r.Context(), a.ID, id, input)
	if errors.Is(err, plugin.ErrToolArguments) {
		plugin.Problem(w, http.StatusBadRequest, "Provide a project name, brief and the current version for edits")
		return
	}
	if replyError(w, err) {
		status := http.StatusOK
		if id == 0 {
			status = http.StatusCreated
		}
		plugin.JSON(w, status, p)
	}
}

func (s *service) storeProject(ctx context.Context, account, id int64, input projectInput) (project, error) {
	if !input.valid() || (id > 0 && input.Version <= 0) {
		return project{}, plugin.ErrToolArguments
	}
	var p project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		p, err = writeProject(ctx, tx, account, id, input)
		return err
	})
	if err == nil {
		s.Publish(account, "project", map[string]any{"project": p, "action": "saved"})
		s.signal(account)
	}
	return p, err
}

func writeProject(ctx context.Context, tx *sql.Tx, account, id int64, input projectInput) (project, error) {
	if id == 0 {
		err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
			VALUES (?,?,?,?,?,?) RETURNING id`, account, input.Name, input.Brief.Description,
			input.Brief.Styles, input.Brief.Avoid, input.Enabled).Scan(&id)
		if err != nil {
			return project{}, err
		}
		return getProject(ctx, tx, account, id)
	}
	existing, err := getProject(ctx, tx, account, id)
	if err != nil {
		return project{}, err
	}
	if existing.Archived || existing.Version != input.Version {
		return project{}, errConflict
	}
	if err := rememberProject(ctx, tx, existing); err != nil {
		return project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,enabled=?,version=version+1
		WHERE account_id=? AND id=?`, input.Name, input.Brief.Description, input.Brief.Styles,
		input.Brief.Avoid, input.Enabled, account, id)
	if err != nil {
		return project{}, err
	}
	return getProject(ctx, tx, account, id)
}

func rememberProject(ctx context.Context, tx *sql.Tx, current project) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO dream_project_versions VALUES (?,?,?,?,?,?,?)", current.ID, current.Version,
		current.Name, current.Brief.Description, current.Brief.Styles, current.Brief.Avoid, current.Enabled)
	return err
}

func (s *service) archiveProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return archiveProject(ctx, tx, a.ID, id)
	})
	if replyError(w, err) {
		s.Publish(a.ID, "project", map[string]any{"id": id, "action": "archived"})
		s.signal(a.ID)
		w.WriteHeader(http.StatusNoContent)
	}
}

func archiveProject(ctx context.Context, tx *sql.Tx, account, id int64) error {
	current, err := getProject(ctx, tx, account, id)
	if err != nil {
		return err
	}
	if current.Archived {
		return errConflict
	}
	if err := rememberProject(ctx, tx, current); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE dream_projects SET archived=1,enabled=0,version=version+1 WHERE id=?", id)
	return err
}

func (s *service) undoProject(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := cardID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var updated project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		updated, err = revertProject(ctx, tx, a.ID, id)
		return err
	})
	if replyError(w, err) {
		s.Publish(a.ID, "project", map[string]any{"project": updated, "action": "restored"})
		s.signal(a.ID)
		plugin.JSON(w, http.StatusOK, updated)
	}
}

func revertProject(ctx context.Context, tx *sql.Tx, account, id int64) (project, error) {
	if _, err := getProject(ctx, tx, account, id); err != nil {
		return project{}, err
	}
	var p project
	err := tx.QueryRowContext(ctx, `DELETE FROM dream_project_versions WHERE project_id=?1 AND version=
		(SELECT max(version) FROM dream_project_versions WHERE project_id=?1)
		RETURNING name,description,styles,avoid,enabled`, id).
		Scan(&p.Name, &p.Brief.Description, &p.Brief.Styles, &p.Brief.Avoid, &p.Enabled)
	if err != nil {
		return project{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_projects SET name=?,description=?,styles=?,avoid=?,enabled=?,archived=0,version=version+1
		WHERE id=?`, p.Name, p.Brief.Description, p.Brief.Styles, p.Brief.Avoid, p.Enabled, id)
	if err != nil {
		return project{}, err
	}
	return getProject(ctx, tx, account, id)
}
