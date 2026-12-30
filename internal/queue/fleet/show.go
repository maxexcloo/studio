package fleet

import (
	"context"
	"sync"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

// ShowLoads has text written with the returned ctx tell the account's screens when Radiance says it
// loads its model (models.ModelLoads) and, from asking until the model begins its reply or work ends,
// what holds it (models.ModelWaits), naming only a model the account may use. Work already ended, as
// a request a chat's reply outlives, tells only that it loads.
func ShowLoads(work context.Context, publish func(int64, string, any) error, client *radiance.Client, db *store.Store, account accounts.Account) context.Context {
	var mu sync.Mutex
	// shown is whether the follow under way has told what holds the model.
	following, shown, unfollow := false, false, func() {}
	follow := func(model string) {
		mu.Lock()
		defer mu.Unlock()
		if following || work.Err() != nil || db.Accounts.CheckModel(work, account, model) != nil {
			return
		}
		ctx, cancel := context.WithCancel(work)
		following, shown, unfollow = true, false, cancel
		go func() {
			defer cancel()
			told := false
			tell := func(why string) {
				if why != "" || told {
					models.ModelWaits.Publish(publish, account.ID, models.ModelWaiting{Model: model, Waiting: why})
				}
				told = why != ""
			}
			FollowLoad(ctx, HoldReason(client, db.Models, model), func(why string) {
				mu.Lock()
				if ctx.Err() == nil {
					shown = shown || why != ""
				}
				mu.Unlock()
				tell(why)
			})
			tell("")
		}()
	}
	ctx := radiance.WithAsked(work, follow)
	ctx = radiance.WithLoading(ctx, func(model string) {
		models.ModelLoads.Publish(publish, account.ID, models.ModelLoading{Model: model})
		// The first look may have come before the load began, so this looks again.
		mu.Lock()
		if !shown {
			unfollow()
			following = false
		}
		mu.Unlock()
		follow(model)
	})
	return radiance.WithBegun(ctx, func() {
		mu.Lock()
		defer mu.Unlock()
		unfollow()
		following = false
	})
}
