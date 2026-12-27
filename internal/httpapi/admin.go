package httpapi

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// adminError words the errors Administration's actions share.
func adminError(err error) error {
	switch {
	case errors.Is(err, store.ErrForbidden):
		return plugin.Refuse(http.StatusForbidden, "Administrator access required")
	case errors.Is(err, store.ErrAccountConflict):
		return plugin.Refuse(http.StatusConflict, "The account or group is in use, conflicts with another identity, or is your own account")
	case errors.Is(err, store.ErrInvalidAccount):
		return plugin.ToolError{Message: "Provide a name of up to 128 characters and a valid role"}
	}
	return itemError(err)
}

// administrators refuses an account that isn't an administrator.
func administrators(account store.Account) error {
	if account.Role != store.Administrator {
		return adminError(store.ErrForbidden)
	}
	return nil
}

func (a API) notifyAccess(ctx context.Context, kind events.Kind[store.AccessChange], account int64, group string) {
	ids, err := a.DB.AccessRecipients(ctx, account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
		return
	}
	for _, recipient := range ids {
		kind.Publish(a.Events.Publish, recipient, store.AccessChange{AccountID: account, GroupID: group})
	}
}

func (a API) admin(ctx context.Context, account store.Account, _ plugin.None) (store.AdminState, error) {
	state, err := a.DB.Admin(ctx, account.ID)
	return state, adminError(err)
}

type accountForm struct {
	Name     *string `json:"name,omitempty"`
	Role     *string `json:"role,omitempty"`
	Subject  string  `json:"subject,omitempty"`
	GroupID  *string `json:"groupId,omitempty"`
	Disabled *bool   `json:"disabled,omitempty"`
	// Password is a local account's new password.
	Password *string `json:"password,omitempty"`
}

type accountEdit struct {
	plugin.AccountID
	accountForm
}

var errSubject = plugin.ToolError{Message: "Provide a username or single sign-on subject for new accounts"}

func (a API) addAccount(ctx context.Context, account store.Account, in accountForm) (store.AdminAccount, error) {
	if err := administrators(account); err != nil {
		return store.AdminAccount{}, err
	}
	// hash is a local account's new password hash.
	var hash string
	if a.Auth.Mode() == "local" {
		var err error
		if in.Subject != "" {
			if in.Subject, err = auth.Username(in.Subject); err != nil {
				return store.AdminAccount{}, plugin.ToolError{Message: err.Error()}
			}
		}
		if hash, err = auth.Hash(orZero(in.Password)); err != nil {
			return store.AdminAccount{}, plugin.ToolError{Message: err.Error()}
		}
	}
	target := store.AdminAccount{Name: strings.TrimSpace(orZero(in.Name)), Subject: a.Auth.Identity(strings.TrimSpace(in.Subject)),
		Role: orZero(in.Role), GroupID: in.GroupID, Disabled: orZero(in.Disabled)}
	if target.Subject == "" || len(in.Subject) > store.MaxSubject {
		return store.AdminAccount{}, errSubject
	}
	if target.Name == "" || len(target.Name) > store.MaxAccountName || (target.Role != store.Administrator && target.Role != store.User) {
		return store.AdminAccount{}, adminError(store.ErrInvalidAccount)
	}
	saved, err := a.DB.SaveAdminAccount(ctx, account.ID, target, false)
	if err != nil {
		return store.AdminAccount{}, adminError(err)
	}
	return a.accountSaved(ctx, account, saved, hash)
}

func (a API) editAccount(ctx context.Context, account store.Account, in accountEdit) (store.AdminAccount, error) {
	if err := administrators(account); err != nil {
		return store.AdminAccount{}, err
	}
	local := a.Auth.Mode() == "local"
	// Beside single sign-on, only an account that already signs in with a password has a
	// username and takes a password.
	passwords := local
	var err error
	if !local && (in.Name != nil || in.Password != nil) {
		if passwords, err = a.Auth.HasPassword(ctx, in.ID); err != nil {
			return store.AdminAccount{}, adminError(err)
		}
	}
	// A password account's name is the username it signs in with, so a rename moves both.
	rename := passwords && in.Name != nil
	if rename {
		in.Subject = *in.Name
	}
	if (local || rename) && in.Subject != "" {
		if in.Subject, err = auth.Username(in.Subject); err != nil {
			return store.AdminAccount{}, plugin.ToolError{Message: err.Error()}
		}
	}
	if rename {
		*in.Name = in.Subject
	}
	// hash is a local account's new password hash.
	var hash string
	if passwords && in.Password != nil {
		if hash, err = auth.Hash(*in.Password); err != nil {
			return store.AdminAccount{}, plugin.ToolError{Message: err.Error()}
		}
	}
	if in.Name != nil {
		*in.Name = strings.TrimSpace(*in.Name)
	}
	patch := store.AccountPatch{Name: in.Name, Role: in.Role, GroupID: in.GroupID, Disabled: in.Disabled,
		Subject: a.Auth.Identity(strings.TrimSpace(in.Subject))}
	if rename {
		patch.Subject = auth.PasswordIdentity(in.Subject)
	}
	if (in.Subject != "" && patch.Subject == "") || len(in.Subject) > store.MaxSubject {
		return store.AdminAccount{}, errSubject
	}
	saved, err := a.DB.EditAdminAccount(ctx, account.ID, in.ID, patch)
	if err != nil {
		return store.AdminAccount{}, adminError(err)
	}
	return a.accountSaved(ctx, account, saved, hash)
}

// accountSaved gives a saved account its new password, if any, and has its browsers read their access again.
func (a API) accountSaved(ctx context.Context, account store.Account, saved store.AdminAccount, hash string) (store.AdminAccount, error) {
	if hash != "" {
		if err := a.DB.SetPassword(ctx, account.ID, saved.ID, hash); err != nil {
			return store.AdminAccount{}, adminError(err)
		}
		saved.Password = true
	}
	a.notifyAccess(ctx, store.AccountChanged, saved.ID, "")
	a.Events.DisconnectAccount(saved.ID)
	return saved, nil
}

func (a API) deleteAccount(ctx context.Context, account store.Account, in plugin.AccountID) (plugin.None, error) {
	if err := administrators(account); err != nil {
		return plugin.None{}, err
	}
	saved, err := a.DB.SaveAdminAccount(ctx, account.ID, store.AdminAccount{ID: in.ID}, true)
	if err != nil {
		return plugin.None{}, adminError(err)
	}
	a.notifyAccess(ctx, store.AccountChanged, saved.ID, "")
	a.Events.DeleteAccount(saved.ID)
	return plugin.None{}, nil
}

type groupKey struct {
	Key string `json:"-" path:"group"`
}

type groupEdit struct {
	groupKey
	store.Group
}

func (a API) addGroup(ctx context.Context, account store.Account, in store.Group) (store.Group, error) {
	return a.saveGroup(ctx, account, groupEdit{groupKey{rand.Text()}, in})
}

func (a API) saveGroup(ctx context.Context, account store.Account, in groupEdit) (store.Group, error) {
	if err := administrators(account); err != nil {
		return store.Group{}, err
	}
	group := in.Group
	group.ID, group.Name = in.Key, strings.TrimSpace(group.Name)
	if !group.Valid() {
		return store.Group{}, plugin.ToolError{Message: "Provide a group name, valid model grants and only known features"}
	}
	if err := a.DB.SaveGroup(ctx, account.ID, group); err != nil {
		return store.Group{}, adminError(err)
	}
	a.notifyAccess(ctx, store.GroupChanged, 0, group.ID)
	return group, nil
}

func (a API) deleteGroup(ctx context.Context, account store.Account, in groupKey) (plugin.None, error) {
	if err := administrators(account); err != nil {
		return plugin.None{}, err
	}
	if err := a.DB.DeleteGroup(ctx, account.ID, in.Key); err != nil {
		return plugin.None{}, adminError(err)
	}
	a.notifyAccess(ctx, store.GroupChanged, 0, in.Key)
	return plugin.None{}, nil
}

type defaultGroup struct {
	GroupID string `json:"groupId"`
}

func (a API) setDefaultGroup(ctx context.Context, account store.Account, in defaultGroup) (plugin.None, error) {
	if err := a.DB.SetDefaultGroup(ctx, account.ID, in.GroupID); err != nil {
		return plugin.None{}, adminError(err)
	}
	a.notifyAccess(ctx, store.GroupDefault, 0, in.GroupID)
	return plugin.None{}, nil
}

// personalFeatures are those a person turns on or off for themselves, which is Uncensored alone;
// groups decide the rest.
type personalFeatures struct {
	UncensoredModels bool `json:"uncensoredModels"`
}

func (a API) setPersonalFeatures(ctx context.Context, account store.Account, in personalFeatures) (store.Account, error) {
	account, err := a.DB.SetPersonalFeatures(ctx, account.ID, map[string]bool{"uncensoredModels": !in.UncensoredModels})
	if err != nil {
		return store.Account{}, itemError(err)
	}
	store.AccountChanged.Publish(a.Events.Publish, account.ID, store.AccessChange{AccountID: account.ID})
	return account, nil
}

func orZero[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}
