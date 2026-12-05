package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"

	"github.com/maxexcloo/studio/internal/store"
)

// importAccounts also counts Studio accounts whose legacy account is gone; it leaves them as they are.
func (i *importer) importAccounts(ctx context.Context, data legacyAccounts) (map[string]int64, int, error) {
	owners := map[string]int64{}
	var gone int
	err := i.db.Write(ctx, func(tx *sql.Tx) error {
		for id, g := range data.Profiles {
			if id == "" {
				continue
			}
			features := map[string]bool{"characters": true, "dream": true, "promptAssistant": true}
			for name, v := range g.Features {
				features[name] = v
			}
			models, _ := json.Marshal(g.GenerationProfiles)
			flags, _ := json.Marshal(features)
			if !i.changed("group", id, rowHash(g.Name, string(models), g.AllModels, string(flags))) {
				continue
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO account_groups VALUES (?,?,?,?,?)
				ON CONFLICT(id) DO UPDATE SET name=excluded.name,models=excluded.models,all_models=excluded.all_models,features=excluded.features`,
				id, g.Name, string(models), g.AllModels, string(flags)); err != nil {
				return err
			}
		}
		group := data.DefaultAccessProfileID
		if _, ok := data.Profiles[group]; !ok {
			if _, ok := data.Profiles["user"]; ok {
				group = "user"
			} else {
				if err := tx.QueryRowContext(ctx, "SELECT group_id FROM account_defaults").Scan(&group); err != nil {
					return err
				}
			}
		}
		if i.changed("default-group", "", rowHash(group)) {
			if _, err := tx.ExecContext(ctx, "UPDATE account_defaults SET group_id=?", group); err != nil {
				return err
			}
		}
		for _, a := range data.Accounts {
			if a.ID == "" {
				continue
			}
			subject := "legacy:" + a.ID
			if a.OIDC.Subject != "" && a.OIDC.Issuer != "" {
				subject = a.OIDC.Issuer + " " + a.OIDC.Subject
			}
			role := store.User
			disabled := a.Disabled
			var groupID *string
			if a.Role == store.Administrator {
				role = store.Administrator
			} else {
				id := a.AccessProfileID
				if _, ok := data.Profiles[id]; !ok {
					id = group
					disabled = true
				}
				groupID = &id
			}
			changed := i.changed("account", a.ID, rowHash(subject, a.Username, role, groupID, disabled))
			var id int64
			err := tx.QueryRowContext(ctx, `SELECT id FROM accounts WHERE legacy_id=? OR (legacy_id IS NULL AND subject=?)
				ORDER BY legacy_id IS NULL LIMIT 1`, a.ID, subject).Scan(&id)
			if err == nil && !changed {
				owners[a.ID] = id
				continue
			}
			switch {
			case errors.Is(err, sql.ErrNoRows):
				err = tx.QueryRowContext(ctx, `INSERT INTO accounts(subject,name,role,group_id,disabled,legacy_id) VALUES(?,?,?,?,?,?)
					RETURNING id`, subject, a.Username, role, groupID, disabled, a.ID).Scan(&id)
			case err == nil:
				_, err = tx.ExecContext(ctx, `UPDATE accounts SET name=?,role=?,group_id=?,disabled=?,legacy_id=?,
					subject=CASE WHEN subject LIKE 'legacy:%' THEN ? ELSE subject END WHERE id=? AND deleted=0`,
					a.Username, role, groupID, disabled, a.ID, subject, id)
			}
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE account_id=? AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND disabled=1)", id, id); err != nil {
				return err
			}
			owners[a.ID] = id
		}
		ids, err := json.Marshal(slices.Collect(maps.Keys(owners)))
		if err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT count(*) FROM accounts WHERE legacy_id IS NOT NULL AND deleted=0
			AND legacy_id NOT IN (SELECT value FROM json_each(?))`, string(ids)).Scan(&gone)
	})
	return owners, gone, err
}

// addLocal maps the data of a single-user legacy Studio, which has no owner, to Studio's local account.
func (i *importer) addLocal(ctx context.Context) error {
	i.stats.Accounts++
	i.owners[""] = 0
	if i.dry {
		return nil
	}
	return i.db.Write(ctx, func(tx *sql.Tx) error {
		var id int64
		err := tx.QueryRowContext(ctx, `INSERT INTO accounts(subject,name,role) VALUES ('local','Studio','administrator')
			ON CONFLICT(subject) DO UPDATE SET subject=excluded.subject RETURNING id`).Scan(&id)
		i.owners[""] = id
		return err
	})
}
