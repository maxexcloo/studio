package push

import (
	"context"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (s *Service) key(w http.ResponseWriter, _ *http.Request, _ store.Account) {
	w.Header().Set("Cache-Control", "no-cache")
	plugin.JSON(w, 200, s.Key)
}

type deviceList struct {
	Devices []Device `json:"devices"`
	// App says the native app can register, which needs Apple's key.
	App bool `json:"app"`
}

func (s *Service) devices(ctx context.Context, a store.Account, _ plugin.None) (deviceList, error) {
	records, err := s.records.list(ctx, a.ID)
	out := deviceList{Devices: make([]Device, 0, len(records)), App: s.apns != nil}
	for _, record := range records {
		out.Devices = append(out.Devices, record.Device)
	}
	return out, err
}

func (s *Service) subscribe(ctx context.Context, a store.Account, in SubscribeRequest) (Device, error) {
	record, err := in.Record()
	if err != nil {
		return Device{}, err
	}
	return s.register(ctx, a, record)
}

// subscribeApp registers the native app, whose settings offer notifications only with Apple's key.
func (s *Service) subscribeApp(ctx context.Context, a store.Account, in AppSubscribeRequest) (Device, error) {
	if s.apns == nil {
		return Device{}, plugin.Refuse(http.StatusConflict, "This Studio can't notify the app")
	}
	record, err := in.Record()
	if err != nil {
		return Device{}, err
	}
	return s.register(ctx, a, record)
}

func (s *Service) register(ctx context.Context, a store.Account, record Subscription) (Device, error) {
	if !s.singleUser {
		record.Session = plugin.Session(ctx)
	}
	return s.records.save(ctx, a.ID, record)
}

type devicePath struct {
	ID string `json:"-" path:"id"`
}

func (s *Service) unsubscribe(ctx context.Context, a store.Account, in devicePath) (plugin.None, error) {
	if !ValidDeviceID(in.ID) {
		return plugin.None{}, plugin.InputError("Invalid Push device ID")
	}
	return plugin.None{}, s.records.delete(ctx, a.ID, in.ID)
}

// preferencesReply is the account's choices with the defaults, for Settings' Use Default.
type preferencesReply struct {
	Preferences
	Defaults Preferences `json:"defaults"`
}

func (s *Service) preferences(ctx context.Context, a store.Account, _ plugin.None) (preferencesReply, error) {
	prefs, err := s.records.preferences(ctx, a.ID)
	return preferencesReply{prefs, defaultPreferences}, err
}

func (s *Service) setPreferences(ctx context.Context, a store.Account, in Preferences) (preferencesReply, error) {
	return preferencesReply{in, defaultPreferences}, s.records.setPreferences(ctx, a.ID, in)
}

// seen clears the app icon badge count once the user has seen their finished jobs.
func (s *Service) seen(ctx context.Context, a store.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.records.clearUnread(ctx, a.ID)
}
