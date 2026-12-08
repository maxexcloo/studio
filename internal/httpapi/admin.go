package httpapi

import (
	"crypto/rand"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/store"
)

func adminResult(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, store.ErrForbidden):
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
	case errors.Is(err, store.ErrAccountConflict):
		plugin.Problem(w, http.StatusConflict, "The account or group is in use, conflicts with another identity, or is your own account")
	default:
		return lookup(w, err)
	}
	return false
}

func (a API) notifyAccess(r *http.Request, kind string, account int64, group string) {
	ids, err := a.DB.AccessRecipients(r.Context(), account, group)
	if err != nil {
		slog.Error("find access event recipients", "error", err)
		return
	}
	for _, recipient := range ids {
		a.Events.Publish(recipient, kind, map[string]any{"accountId": account, "groupId": group})
	}
}

func (a API) admin(w http.ResponseWriter, r *http.Request, session auth.Session) {
	state, err := a.DB.Admin(r.Context(), session.Account.ID)
	if adminResult(w, err) {
		plugin.JSON(w, http.StatusOK, state)
	}
}

func (a API) adminAccount(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	var target store.AdminAccount
	var ok bool
	if r.Method != http.MethodPost {
		target.ID, ok = plugin.PathID(w, r, "id", "account")
		if !ok {
			return
		}
	}
	var saved store.AdminAccount
	var err error
	// hash is a local account's new password hash.
	var hash string
	switch r.Method {
	case http.MethodDelete:
		saved, err = a.DB.SaveAdminAccount(r.Context(), session.Account.ID, target, true)
	default:
		var form struct {
			Name     *string `json:"name,omitempty"`
			Role     *string `json:"role,omitempty"`
			Subject  string  `json:"subject,omitempty"`
			GroupID  *string `json:"groupId,omitempty"`
			Disabled *bool   `json:"disabled,omitempty"`
			// Password is a local account's new password.
			Password *string `json:"password,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		local := a.Auth.Mode() == "local"
		if local && form.Subject != "" {
			if form.Subject, err = auth.Username(form.Subject); err != nil {
				plugin.Problem(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		if local && (form.Password != nil || r.Method == http.MethodPost) {
			if hash, err = auth.Hash(ptrValue(form.Password)); err != nil {
				plugin.Problem(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		if form.Name != nil {
			*form.Name = strings.TrimSpace(*form.Name)
		}
		patch := store.AccountPatch{Name: form.Name, Role: form.Role, GroupID: form.GroupID, Disabled: form.Disabled,
			Subject: a.Auth.Identity(strings.TrimSpace(form.Subject))}
		if (form.Subject != "" && patch.Subject == "") || len(form.Subject) > 512 || (r.Method == http.MethodPost && patch.Subject == "") {
			plugin.Problem(w, http.StatusBadRequest, "Provide a username or single sign-on subject for new accounts")
			return
		}
		if r.Method == http.MethodPost {
			target.Subject = patch.Subject
			if form.Name != nil {
				target.Name = *form.Name
			}
			if form.Role != nil {
				target.Role = *form.Role
			}
			if form.Disabled != nil {
				target.Disabled = *form.Disabled
			}
			target.GroupID = form.GroupID
			if target.Name == "" || len(target.Name) > 128 || (target.Role != store.Administrator && target.Role != store.User) {
				err = store.ErrInvalidAccount
				break
			}
			saved, err = a.DB.SaveAdminAccount(r.Context(), session.Account.ID, target, false)
		} else {
			saved, err = a.DB.EditAdminAccount(r.Context(), session.Account.ID, target.ID, patch)
		}
	}
	if errors.Is(err, store.ErrInvalidAccount) {
		plugin.Problem(w, http.StatusBadRequest, "Provide a name of up to 128 characters and a valid role")
		return
	}
	if err == nil && hash != "" {
		err = a.DB.SetPassword(r.Context(), session.Account.ID, saved.ID, hash)
	}
	if !adminResult(w, err) {
		return
	}
	a.notifyAccess(r, "account.changed", saved.ID, "")
	a.Events.DisconnectAccount(saved.ID)
	switch r.Method {
	case http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
	case http.MethodPost:
		plugin.JSON(w, http.StatusCreated, saved)
	default:
		plugin.JSON(w, http.StatusOK, saved)
	}
}

func (a API) adminGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	key := r.PathValue("group")
	if r.Method == http.MethodDelete {
		if adminResult(w, a.DB.DeleteGroup(r.Context(), session.Account.ID, key)) {
			a.notifyAccess(r, "group.changed", 0, key)
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	var group store.Group
	if !plugin.Decode(w, r, &group) {
		return
	}
	group.Name = strings.TrimSpace(group.Name)
	if group.Name == "" || len(group.Name) > 80 || len(group.Models) > 500 {
		plugin.Problem(w, http.StatusBadRequest, "Provide a group name and valid model grants")
		return
	}
	for _, model := range group.Models {
		if strings.TrimSpace(model) == "" || len(model) > 256 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid model grant")
			return
		}
	}
	for key := range group.Features {
		if !slices.Contains([]string{"characters", "cloudModels", "dream", "loras", "promptAssistant", "uncensoredModels"}, key) {
			plugin.Problem(w, http.StatusBadRequest, "Unknown group feature")
			return
		}
	}
	status := http.StatusOK
	if key == "" {
		key = rand.Text()
		status = http.StatusCreated
	}
	group.ID = key
	if adminResult(w, a.DB.SaveGroup(r.Context(), session.Account.ID, group)) {
		a.notifyAccess(r, "group.changed", 0, key)
		plugin.JSON(w, status, group)
	}
}

func (a API) adminDefault(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct{ GroupID string }
	if !plugin.Decode(w, r, &form) {
		return
	}
	if adminResult(w, a.DB.SetDefaultGroup(r.Context(), session.Account.ID, form.GroupID)) {
		a.notifyAccess(r, "group.default", 0, form.GroupID)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) personalFeatures(w http.ResponseWriter, r *http.Request, session auth.Session) {
	// Uncensored is the one feature a person turns off for themselves; groups decide the rest.
	var off struct {
		UncensoredModels bool `json:"uncensoredModels"`
	}
	if !plugin.Decode(w, r, &off) {
		return
	}
	account, err := a.DB.SetPersonalFeatures(r.Context(), session.Account.ID, map[string]bool{"uncensoredModels": off.UncensoredModels})
	if lookup(w, err) {
		a.Events.Publish(account.ID, "account.changed", map[string]int64{"accountId": account.ID})
		plugin.JSON(w, http.StatusOK, account)
	}
}

func (a API) adminModelPolicy(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Model      string
		Uncensored bool
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.Model == "" || len(form.Model) > 256 {
		plugin.Problem(w, http.StatusBadRequest, "Provide a model ID")
		return
	}
	if adminResult(w, a.DB.SetRestrictedModel(r.Context(), session.Account.ID, form.Model, form.Uncensored)) {
		a.notifyAccess(r, "model.policy.changed", 0, "*")
		w.WriteHeader(http.StatusNoContent)
	}
}

func ptrValue(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
