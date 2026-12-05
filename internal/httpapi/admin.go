package httpapi

import (
	"crypto/rand"
	"errors"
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
		problem(w, http.StatusForbidden, "Administrator access required")
	case errors.Is(err, store.ErrAccountConflict):
		problem(w, http.StatusConflict, "The account or group is in use, conflicts with another identity, or is your own account")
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
		send(w, http.StatusOK, state)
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
		target.ID, ok = id(w, r)
		if !ok {
			return
		}
	}
	var saved store.AdminAccount
	var err error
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
		}
		if !decode(w, r, &form) {
			return
		}
		if form.Name != nil {
			*form.Name = strings.TrimSpace(*form.Name)
		}
		patch := store.AccountPatch{Name: form.Name, Role: form.Role, GroupID: form.GroupID, Disabled: form.Disabled,
			Subject: a.Auth.Identity(strings.TrimSpace(form.Subject))}
		if (form.Subject != "" && patch.Subject == "") || len(form.Subject) > 512 || (r.Method == http.MethodPost && patch.Subject == "") {
			problem(w, http.StatusBadRequest, "Provide a configured OIDC subject for new accounts")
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
		problem(w, http.StatusBadRequest, "Provide a name of up to 128 characters and a valid role")
		return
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
		send(w, http.StatusCreated, saved)
	default:
		send(w, http.StatusOK, saved)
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
	if !decode(w, r, &group) {
		return
	}
	group.Name = strings.TrimSpace(group.Name)
	if group.Name == "" || len(group.Name) > 80 || len(group.Models) > 500 {
		problem(w, http.StatusBadRequest, "Provide a group name and valid model grants")
		return
	}
	for _, model := range group.Models {
		if strings.TrimSpace(model) == "" || len(model) > 256 {
			problem(w, http.StatusBadRequest, "Invalid model grant")
			return
		}
	}
	for key := range group.Features {
		if !slices.Contains([]string{"characters", "cloudModels", "dream", "loras", "promptAssistant", "uncensoredModels"}, key) {
			problem(w, http.StatusBadRequest, "Unknown group feature")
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
		send(w, status, group)
	}
}

func (a API) adminDefault(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct{ GroupID string }
	if !decode(w, r, &form) {
		return
	}
	if adminResult(w, a.DB.SetDefaultGroup(r.Context(), session.Account.ID, form.GroupID)) {
		a.notifyAccess(r, "group.default", 0, form.GroupID)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) personalFeatures(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var off map[string]bool
	if !decode(w, r, &off) {
		return
	}
	for key := range off {
		if key != "loras" && key != "uncensoredModels" {
			problem(w, http.StatusBadRequest, "Unknown personal feature")
			return
		}
	}
	account, err := a.DB.SetPersonalFeatures(r.Context(), session.Account.ID, off)
	if lookup(w, err) {
		a.Events.Publish(account.ID, "account.changed", map[string]int64{"accountId": account.ID})
		send(w, http.StatusOK, account)
	}
}

func (a API) adminModelPolicy(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Model      string
		Uncensored bool
	}
	if !decode(w, r, &form) {
		return
	}
	if form.Model == "" || len(form.Model) > 256 {
		problem(w, http.StatusBadRequest, "Provide a model ID")
		return
	}
	if adminResult(w, a.DB.SetRestrictedModel(r.Context(), session.Account.ID, form.Model, form.Uncensored)) {
		a.notifyAccess(r, "model.policy.changed", 0, "*")
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a API) legacySync(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	if r.Method == http.MethodPost {
		if !a.Legacy.Start() {
			problem(w, http.StatusConflict, "A legacy sync is already running")
			return
		}
		send(w, http.StatusAccepted, a.Legacy.Status())
		return
	}
	send(w, http.StatusOK, a.Legacy.Status())
}
