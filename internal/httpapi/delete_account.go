package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// stopWithin is how long erasing an account waits for its running jobs to stop.
const stopWithin = 30 * time.Second

// deleteAccount signs a user out for good, then erases everything that was theirs.
func (a API) deleteAccount(ctx context.Context, account accounts.Account, in plugin.AccountID) (plugin.None, error) {
	if err := core.Administrators(account); err != nil {
		return plugin.None{}, err
	}
	if err := a.DB.Accounts.DeleteAccount(ctx, account.ID, in.ID); err != nil {
		return plugin.None{}, core.AdminError(err)
	}
	core.NotifyAccess(ctx, a.DB, a.Events.Publish, accounts.AccountChanged, in.ID, "")
	a.Events.DeleteAccount(in.ID)
	// Closing the page doesn't stop it.
	if err := a.eraseAccount(context.WithoutCancel(ctx), in.ID); err != nil {
		slog.Error("Erase a deleted account", "account", in.ID, "error", err)
		return plugin.None{}, plugin.Refuse(http.StatusInternalServerError, "The user is deleted, but some of what they had is left. Studio erases the rest when it next starts.")
	}
	return plugin.None{}, nil
}

// EraseDeleted finishes erasing the accounts a stop of Studio left partly erased, once, at start.
func (a API) EraseDeleted(ctx context.Context) {
	accounts, err := a.DB.Accounts.ErasingAccounts(ctx)
	if err != nil {
		slog.Error("Find the deleted accounts to erase", "error", err)
	}
	for _, id := range accounts {
		if err := a.eraseAccount(ctx, id); err != nil && ctx.Err() == nil {
			slog.Error("Erase a deleted account", "account", id, "error", err)
		}
	}
}

// eraseAccount stops a deleted account's jobs, then deletes its gallery's files and all its records.
func (a API) eraseAccount(ctx context.Context, id int64) error {
	jobs, err := a.DB.Jobs.Stoppable(ctx, id)
	if err != nil {
		return err
	}
	if _, err := a.Queue.StopAll(ctx, accounts.Account{ID: id}); err != nil {
		return err
	}
	// One that won't stop can't save its results once the account is gone.
	for until := time.Now().Add(stopWithin); len(jobs) > 0 && time.Now().Before(until); {
		if !a.Queue.Sent(jobs[0].ID) {
			jobs = jobs[1:]
			continue
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
	if err := a.Media.EraseGallery(ctx, id); err != nil {
		return err
	}
	if err := a.DB.EraseAccount(ctx, id); err != nil {
		return err
	}
	// What was published meanwhile is forgotten too.
	a.Events.DeleteAccount(id)
	return nil
}
