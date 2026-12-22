package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type AdminAccount struct {
	ID       int64   `json:"id"`
	Name     string  `json:"name"`
	Subject  string  `json:"identity"`
	Role     string  `json:"role"`
	GroupID  *string `json:"groupId"`
	Disabled bool    `json:"disabled"`
	// Password says the account signs in with a password, which an administrator can set.
	Password bool `json:"password"`
}

type AdminState struct {
	Features         []Feature      `json:"features"`
	Accounts         []AdminAccount `json:"accounts"`
	Groups           []Group        `json:"groups"`
	RestrictedModels []string       `json:"restrictedModels"`
	DefaultGroup     string         `json:"defaultGroup"`
}

func (s *Store) Admin(ctx context.Context, actor int64) (AdminState, error) {
	state := AdminState{Accounts: []AdminAccount{}, Features: Features, Groups: []Group{}}
	err := s.Read(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT id,name,subject,role,group_id,disabled,coalesce(password_hash,'')<>'' FROM accounts WHERE deleted=0 ORDER BY id")
		if err != nil {
			return err
		}
		state.Accounts, err = Collect(rows, func(rows *sql.Rows) (AdminAccount, error) {
			var a AdminAccount
			err := rows.Scan(&a.ID, &a.Name, &a.Subject, &a.Role, &a.GroupID, &a.Disabled, &a.Password)
			return a, err
		})
		if err != nil {
			return err
		}
		groups, err := tx.QueryContext(ctx, "SELECT id,name,models,all_models,features FROM account_groups ORDER BY name,id")
		if err != nil {
			return err
		}
		defer groups.Close()
		for groups.Next() {
			var g Group
			var models, features string
			if err := groups.Scan(&g.ID, &g.Name, &models, &g.AllModels, &features); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(models), &g.Models); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(features), &g.Features); err != nil {
				return err
			}
			state.Groups = append(state.Groups, g)
		}
		if err := groups.Err(); err != nil {
			return err
		}
		policies, err := tx.QueryContext(ctx, "SELECT model FROM restricted_models ORDER BY model")
		if err != nil {
			return err
		}
		defer policies.Close()
		state.RestrictedModels = []string{}
		for policies.Next() {
			var model string
			if err := policies.Scan(&model); err != nil {
				return err
			}
			state.RestrictedModels = append(state.RestrictedModels, model)
		}
		if err := policies.Err(); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT group_id FROM account_defaults").Scan(&state.DefaultGroup)
	})
	return state, err
}

func (s *Store) SaveGroup(ctx context.Context, actor int64, group Group) error {
	models, err := json.Marshal(group.Models)
	if err != nil {
		return err
	}
	features, err := json.Marshal(group.Features)
	if err != nil {
		return err
	}
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO account_groups VALUES (?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET name=excluded.name,models=excluded.models,all_models=excluded.all_models,features=excluded.features`,
			group.ID, group.Name, string(models), group.AllModels, string(features))
		return err
	})
}

func (s *Store) DeleteGroup(ctx context.Context, actor int64, id string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		var used bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE group_id=? UNION ALL
			 SELECT 1 FROM account_defaults WHERE group_id=?)`, id, id).Scan(&used); err != nil {
			return err
		}
		if used {
			return ErrAccountConflict
		}
		return tx.QueryRowContext(ctx, "DELETE FROM account_groups WHERE id=? RETURNING id", id).Scan(&id)
	})
}

func (s *Store) SetDefaultGroup(ctx context.Context, actor int64, id string) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `UPDATE account_defaults SET group_id=? WHERE EXISTS(
			SELECT 1 FROM account_groups WHERE id=?) RETURNING group_id`, id, id).Scan(&id)
	})
}

// MaxAccountName bounds an account's name and MaxSubject its sign-in identity, in bytes.
const (
	MaxAccountName = 128
	MaxSubject     = 512
)

// ErrInvalidAccount reports an account edit without a name of up to MaxAccountName bytes or a known role.
var ErrInvalidAccount = errors.New("Provide a name and a valid role")

// AccountPatch changes only the fields it carries, so a partial edit can never re-enable or
// demote an account.
type AccountPatch struct {
	Name     *string
	Role     *string
	GroupID  *string
	Disabled *bool
	Subject  string
}

// EditAdminAccount applies a patch to the account as it stands, in one transaction.
func (s *Store) EditAdminAccount(ctx context.Context, actor, id int64, p AccountPatch) (AdminAccount, error) {
	var a AdminAccount
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT id,name,role,group_id,disabled,coalesce(password_hash,'')<>'' FROM accounts WHERE id=? AND deleted=0", id).
			Scan(&a.ID, &a.Name, &a.Role, &a.GroupID, &a.Disabled, &a.Password); err != nil {
			return err
		}
		if p.Name != nil {
			a.Name = *p.Name
		}
		if p.Role != nil {
			a.Role = *p.Role
		}
		if p.GroupID != nil {
			a.GroupID = p.GroupID
		}
		if p.Disabled != nil {
			a.Disabled = *p.Disabled
		}
		a.Subject = p.Subject
		if a.Name == "" || len(a.Name) > MaxAccountName || (a.Role != Administrator && a.Role != User) {
			return ErrInvalidAccount
		}
		return saveAccount(ctx, tx, actor, &a, false)
	})
	return a, err
}

func (s *Store) SaveAdminAccount(ctx context.Context, actor int64, a AdminAccount, remove bool) (AdminAccount, error) {
	err := s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		return saveAccount(ctx, tx, actor, &a, remove)
	})
	return a, err
}

func saveAccount(ctx context.Context, tx *sql.Tx, actor int64, a *AdminAccount, remove bool) error {
	if a.ID == actor {
		return ErrAccountConflict
	}
	if remove {
		if err := tx.QueryRowContext(ctx, `UPDATE accounts SET deleted=1, disabled=1,group_id=NULL
			WHERE id=? AND deleted=0 RETURNING id`, a.ID).Scan(&a.ID); err != nil {
			return err
		}
	} else {
		if a.Role == Administrator {
			a.GroupID = nil
		} else {
			group := ""
			if a.GroupID != nil {
				group = *a.GroupID
			}
			err := tx.QueryRowContext(ctx, `SELECT id FROM account_groups WHERE
				id=coalesce(nullif(?,''),(SELECT group_id FROM account_defaults))`, group).Scan(&group)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrAccountConflict
			}
			if err != nil {
				return err
			}
			a.GroupID = &group
		}
		if a.Subject != "" {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE subject=? AND id<>?)`, a.Subject, a.ID).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return ErrAccountConflict
			}
		}
		if a.Role == User {
			if a.GroupID == nil {
				a.GroupID = new(string)
				if err := tx.QueryRowContext(ctx, "SELECT group_id FROM account_defaults").Scan(a.GroupID); err != nil {
					return err
				}
			} else {
				var exists bool
				if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM account_groups WHERE id=?)", *a.GroupID).Scan(&exists); err != nil {
					return err
				}
				if !exists {
					return ErrAccountConflict
				}
			}
		}
		if a.ID == 0 {
			return tx.QueryRowContext(ctx, `INSERT INTO accounts(subject,name,role,group_id,disabled) VALUES(?,?,?,?,?)
				RETURNING id`, a.Subject, a.Name, a.Role, a.GroupID, a.Disabled).Scan(&a.ID)
		}
		if err := tx.QueryRowContext(ctx, `UPDATE accounts SET name=?,role=?,group_id=?,disabled=?,subject=coalesce(nullif(?,''),subject)
				WHERE id=? AND deleted=0 RETURNING subject`, a.Name, a.Role, a.GroupID, a.Disabled, a.Subject, a.ID).Scan(&a.Subject); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE account_id=?", a.ID)
	return err
}

func (s *Store) AccessRecipients(ctx context.Context, account int64, group string) ([]int64, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT id FROM accounts WHERE deleted=0 AND
		(id=? OR (disabled=0 AND (role='administrator' OR group_id=? OR ?='*')))`, account, group, group)
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

// Administrators are the enabled administrators' accounts.
func (s *Store) Administrators(ctx context.Context) ([]int64, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT id FROM accounts WHERE deleted=0 AND disabled=0 AND role='administrator'")
	if err != nil {
		return nil, err
	}
	return Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

func (s *Store) RestrictedModel(ctx context.Context, model string) (bool, error) {
	var restricted bool
	err := s.read.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM restricted_models WHERE model=?)", model).Scan(&restricted)
	return restricted, err
}

func (s *Store) RestrictedModels(ctx context.Context) (map[string]bool, error) {
	rows, err := s.read.QueryContext(ctx, "SELECT model FROM restricted_models ORDER BY model")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]bool{}
	for rows.Next() {
		var model string
		if err := rows.Scan(&model); err != nil {
			return nil, err
		}
		result[model] = true
	}
	return result, rows.Err()
}

func (s *Store) SetRestrictedModel(ctx context.Context, actor int64, model string, restricted bool) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		if err := requireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		query := "DELETE FROM restricted_models WHERE model=?"
		if restricted {
			query = "INSERT OR IGNORE INTO restricted_models VALUES(?)"
		}
		_, err := tx.ExecContext(ctx, query, model)
		return err
	})
}
