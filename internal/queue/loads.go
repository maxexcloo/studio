package queue

import (
	"context"
	"sync"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// ShowLoads has text written with the returned ctx tell the account's screens when Radiance loads
// its model (store.ModelLoads) and, until the model begins its reply or work ends, how far that is
// (store.ModelWaits), naming only a model the account may use. Work already ended, as a request a
// chat's reply outlives, tells only that it loads.
func ShowLoads(work context.Context, publish func(int64, string, any) error, client *radiance.Client, db *store.Store, account store.Account) context.Context {
	var mu sync.Mutex
	following, unfollow := false, func() {}
	ctx := radiance.WithLoading(work, func(model string) {
		store.ModelLoads.Publish(publish, account.ID, store.ModelLoading{Model: model})
		mu.Lock()
		defer mu.Unlock()
		if following || work.Err() != nil || db.CheckModel(work, account, model) != nil {
			return
		}
		ctx, cancel := context.WithCancel(work)
		following, unfollow = true, cancel
		show := func(why string) {
			store.ModelWaits.Publish(publish, account.ID, store.ModelWaiting{Model: model, Waiting: why})
		}
		go func() {
			defer cancel()
			FollowLoad(ctx, HoldReason(client, db, model), show)
			show("")
		}()
	})
	return radiance.WithBegun(ctx, func() {
		mu.Lock()
		defer mu.Unlock()
		unfollow()
		following = false
	})
}
