package core

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// AdminError words the errors Administration's actions share.
func AdminError(err error) error {
	switch {
	case errors.Is(err, accounts.ErrForbidden):
		return plugin.Refuse(http.StatusForbidden, "Administrator access required")
	case errors.Is(err, accounts.ErrAccountConflict):
		return plugin.Refuse(http.StatusConflict, "The account or group is in use, conflicts with another identity, or is your own account")
	case errors.Is(err, accounts.ErrInvalidAccount):
		return plugin.ToolError{Message: "Provide a name of up to 128 characters and a valid role"}
	}
	return ItemError(err)
}

// Administrators refuses an account that isn't an administrator.
func Administrators(account accounts.Account) error {
	if account.Role != accounts.Administrator {
		return AdminError(accounts.ErrForbidden)
	}
	return nil
}

// ItemError names a missing record as an item.
func ItemError(err error) error { return plugin.Missing(err, "Item not found") }

// Lookup answers a failed request as every feature does, naming a missing record as an item.
func Lookup(w http.ResponseWriter, err error) bool { return plugin.Respond(w, err, "Item not found") }
