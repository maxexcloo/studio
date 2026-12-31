package personal

import (
	"cmp"
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// me is the signed-in account and what the web app starts from.
type me struct {
	accounts.Account
	EnabledPlugins []string `json:"enabledPlugins"`
	// Password says the account signs in with a password, which it can change.
	Password bool `json:"password"`
	// Setup opens the setup steps, for the first administrator of a new Studio.
	Setup   bool   `json:"setup"`
	Updates bool   `json:"updates,omitempty"`
	Version string `json:"version"`
}

func (a API) me(ctx context.Context, account accounts.Account, _ plugin.None) (me, error) {
	password, err := a.Auth.HasPassword(ctx, account.ID)
	if err != nil {
		return me{}, err
	}
	setup, err := a.Settings.NeedsSetup(ctx, account)
	return me{account, a.PluginNames, password, setup, account.Role == accounts.Administrator && a.Settings.Updater != nil, a.Version}, err
}

type displayName struct {
	Name string `json:"name"`
}

func (a API) updateMe(ctx context.Context, account accounts.Account, in displayName) (accounts.Account, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > accounts.MaxAccountName {
		return accounts.Account{}, plugin.ToolError{Message: "Provide a display name of up to 128 characters"}
	}
	// Someone who signs in with a password is shown by the name they sign in with.
	if password, err := a.Auth.HasPassword(ctx, account.ID); err != nil {
		return accounts.Account{}, core.ItemError(err)
	} else if password {
		return accounts.Account{}, plugin.Refuse(http.StatusConflict, "Change your username in Settings instead")
	}
	account, err := a.DB.Accounts.RenameAccount(ctx, account.ID, name)
	if err != nil {
		return accounts.Account{}, core.ItemError(err)
	}
	core.NotifyAccess(ctx, a.DB, a.Events.Publish, accounts.AccountChanged, account.ID, "")
	return account, nil
}

// personalFeatures are those a person turns on or off for themselves, which is Uncensored alone;
// groups decide the rest.
type personalFeatures struct {
	UncensoredModels bool `json:"uncensoredModels"`
}

func (a API) setPersonalFeatures(ctx context.Context, account accounts.Account, in personalFeatures) (accounts.Account, error) {
	account, err := a.DB.Accounts.SetPersonalFeatures(ctx, account.ID, map[string]bool{"uncensoredModels": !in.UncensoredModels})
	if err != nil {
		return accounts.Account{}, core.ItemError(err)
	}
	accounts.AccountChanged.Publish(a.Events.Publish, account.ID, accounts.AccessChange{AccountID: account.ID})
	return account, nil
}

// Stats answers what the account has made, its days counted in the browser's time zone.
func (a API) Stats(ctx context.Context, account accounts.Account, in plugin.StatsQuery) (statistics.AccountStats, error) {
	zone, err := time.LoadLocation(cmp.Or(in.TimeZone, "UTC"))
	if err != nil {
		return statistics.AccountStats{}, plugin.ToolError{Message: "Choose a time zone"}
	}
	stats, err := a.DB.Statistics.Stats(ctx, account.ID, zone)
	if err == nil && stats.Model != "" {
		stats.ModelName = modelnames.Of(ctx, a.DB.Models, stats.Model)
	}
	return stats, err
}
