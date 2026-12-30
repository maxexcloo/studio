package accounts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store/database"
)

const Administrator = "administrator"
const User = "user"

var ErrForbidden = errors.New("Administrator access required")
var ErrAccountConflict = errors.New("Account or group conflicts with existing access settings")

// Feature is a capability a group can grant: Label names it in the app, Description says what it
// allows, Refusal names it in the error shown to someone without it.
type Feature struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Refusal     string `json:"-"`
	// Needs names the plugin the feature means nothing without; the app hides it while that plugin is off.
	Needs string `json:"needs,omitempty"`
}

// Features lists every feature a group can grant.
var Features = []Feature{
	{"cloudModels", "Cloud Models", "Image, video and text models that run in the cloud.", "cloud models", "cloud"},
	{"dream", "Dream", "Studio makes new work by itself for them to judge.", "Dream", "dream"},
	{"loras", "LoRAs", "The LoRA library and LoRAs in the composer.", "LoRAs", ""},
	{"promptAssistant", "Prompt Assistant", "Enhance, suggestions and prompt rewriting.", "the prompt assistant", ""},
	{"uncensoredModels", "Uncensored Models", "Models marked uncensored in Administration › Models, or whose names say so.", "uncensored models", ""},
}

// features indexes Features by key.
var features = func() map[string]Feature {
	m := make(map[string]Feature, len(Features))
	for _, f := range Features {
		m[f.Key] = f
	}
	return m
}()

// FeatureError refuses an account whose group does not grant a feature.
type FeatureError string

func (f FeatureError) Error() string {
	return "Your account does not have access to " + features[string(f)].Refusal
}

type Group struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Models    []string        `json:"models"`
	AllModels bool            `json:"allModels"`
	Features  map[string]bool `json:"features"`
}

// MaxGroupName bounds a group's name, in bytes.
const MaxGroupName = 80

// Valid reports whether a group has a name of up to MaxGroupName bytes, at most 500 model grants and
// only known features.
func (g Group) Valid() bool {
	for _, model := range g.Models {
		if strings.TrimSpace(model) == "" || len(model) > 256 {
			return false
		}
	}
	for key := range g.Features {
		if _, known := features[key]; !known {
			return false
		}
	}
	return strings.TrimSpace(g.Name) != "" && len(g.Name) <= MaxGroupName && len(g.Models) <= 500
}

type Access struct {
	AllModels bool            `json:"allModels"`
	Models    []string        `json:"models"`
	Features  map[string]bool `json:"features"`
	// Off are the features the account's group allows that the person turned off for themselves.
	Off []string `json:"off,omitempty"`
}

func (a Account) AllowsModel(model string) bool {
	return a.Access.AllModels || slices.Contains(a.Access.Models, model)
}

const accountFields = `a.id,a.name,a.role,a.group_id,g.name,g.all_models,g.models,g.features,a.feature_off,a.subject='local'`
const enabledAccount = `a.disabled=0 AND a.deleted=0 AND (a.role='administrator' OR g.id IS NOT NULL)`

func scanAccount(row database.Scanner) (Account, error) {
	var a Account
	var models, granted, off *string
	var all *bool
	err := row.Scan(&a.ID, &a.Name, &a.Role, &a.GroupID, &a.GroupName, &all, &models, &granted, &off, &a.Local)
	if err != nil {
		return a, err
	}
	a.Access.Models = []string{}
	a.Access.Features = make(map[string]bool, len(features))
	group, narrowed := map[string]bool{}, map[string]bool{}
	if off != nil {
		if err := json.Unmarshal([]byte(*off), &narrowed); err != nil {
			return a, err
		}
	}
	if granted != nil {
		if err := json.Unmarshal([]byte(*granted), &group); err != nil {
			return a, err
		}
	}
	if models != nil && *models != "null" {
		if err := json.Unmarshal([]byte(*models), &a.Access.Models); err != nil {
			return a, err
		}
	}
	admin := a.Role == Administrator
	a.Access.AllModels = admin || (all != nil && *all)
	for key := range features {
		allowed := admin || group[key]
		a.Access.Features[key] = allowed && !narrowed[key]
		if allowed && narrowed[key] {
			a.Access.Off = append(a.Access.Off, key)
		}
	}
	slices.Sort(a.Access.Off)
	return a, nil
}

func FetchAccount(ctx context.Context, tx *sql.Tx, id int64) (Account, error) {
	return scanAccount(tx.QueryRowContext(ctx, "SELECT "+accountFields+
		" FROM accounts a LEFT JOIN account_groups g ON g.id=a.group_id WHERE a.id=? AND "+enabledAccount, id))
}

func RequireAdmin(ctx context.Context, tx *sql.Tx, actor int64) error {
	var allowed bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE id=? AND role='administrator' AND disabled=0 AND deleted=0)`, actor).Scan(&allowed)
	if err == nil && !allowed {
		return ErrForbidden
	}
	return err
}

func (s *Store) SignIn(ctx context.Context, subject, name string, bootstrap bool) (Account, error) {
	var account Account
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		var id int64
		var deleted bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM deleted_accounts WHERE subject_hash=?)", TokenHash(subject)).Scan(&deleted)
		if err != nil {
			return err
		}
		if deleted {
			return sql.ErrNoRows
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO accounts(subject,name,role,group_id)
			VALUES (?,?,CASE WHEN ? THEN 'administrator' ELSE 'user' END,(SELECT group_id FROM account_defaults))
			ON CONFLICT(subject) DO UPDATE SET subject=excluded.subject WHERE accounts.deleted=0 AND accounts.disabled=0
			RETURNING id`, subject, name, subject == "local").Scan(&id)
		if err != nil {
			return err
		}
		if bootstrap {
			if _, err := tx.ExecContext(ctx, `UPDATE accounts SET role='administrator',group_id=NULL WHERE id=?
				AND NOT EXISTS(SELECT 1 FROM accounts WHERE role='administrator' AND disabled=0 AND deleted=0
				AND subject<>'local' AND subject NOT LIKE 'local %')`, id); err != nil {
				return err
			}
		}
		account, err = FetchAccount(ctx, tx, id)
		return err
	})
	return account, err
}

func (s *Store) SetPersonalFeatures(ctx context.Context, id int64, off map[string]bool) (Account, error) {
	var a Account
	data, err := json.Marshal(off)
	if err != nil {
		return a, err
	}
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE accounts SET feature_off=? WHERE id=?", string(data), id); err != nil {
			return err
		}
		var err error
		a, err = FetchAccount(ctx, tx, id)
		return err
	})
	return a, err
}

// RenameAccount updates an account's display name without changing its sign-in identity.
func (s *Store) RenameAccount(ctx context.Context, id int64, name string) (Account, error) {
	var a Account
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE accounts SET name=? WHERE id=? AND deleted=0", name, id); err != nil {
			return err
		}
		var err error
		a, err = FetchAccount(ctx, tx, id)
		return err
	})
	return a, err
}

var ErrModelAccess = errors.New("Your account does not have access to this model")

func (s *Store) CheckModel(ctx context.Context, a Account, model string) error {
	if !a.AllowsModel(model) {
		return ErrModelAccess
	}
	if a.Access.Features["uncensoredModels"] {
		return nil
	}
	restricted, err := s.models.RestrictedModel(ctx, model)
	if err != nil {
		return err
	}
	if restricted {
		return ErrModelAccess
	}
	return nil
}

func (s *Store) EnabledAccount(ctx context.Context, id int64) (Account, error) {
	return scanAccount(s.db.ReadDB.QueryRowContext(ctx, "SELECT "+accountFields+
		" FROM accounts a LEFT JOIN account_groups g ON g.id=a.group_id WHERE a.id=? AND "+enabledAccount, id))
}
