package push

import (
	"context"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func (s *Service) key(w http.ResponseWriter, _ *http.Request, _ accounts.Account) {
	w.Header().Set("Cache-Control", "no-cache")
	plugin.JSON(w, 200, s.Key)
}

type deviceList struct {
	Devices []Device `json:"devices"`
}

func (s *Service) devices(ctx context.Context, a accounts.Account, _ plugin.None) (deviceList, error) {
	records, err := s.records.list(ctx, a.ID)
	out := deviceList{make([]Device, 0, len(records))}
	for _, record := range records {
		out.Devices = append(out.Devices, record.Device)
	}
	return out, err
}

func (s *Service) subscribe(ctx context.Context, a accounts.Account, in SubscribeRequest) (Device, error) {
	record, err := in.Record()
	if err != nil {
		return Device{}, err
	}
	if !s.singleUser {
		record.Session = plugin.Session(ctx)
	}
	return s.records.save(ctx, a.ID, record)
}

type devicePath struct {
	ID string `json:"-" path:"id"`
}

func (s *Service) unsubscribe(ctx context.Context, a accounts.Account, in devicePath) (plugin.None, error) {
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

func (s *Service) preferences(ctx context.Context, a accounts.Account, _ plugin.None) (preferencesReply, error) {
	prefs, err := s.records.preferences(ctx, a.ID)
	return preferencesReply{prefs, defaultPreferences}, err
}

func (s *Service) setPreferences(ctx context.Context, a accounts.Account, in Preferences) (preferencesReply, error) {
	return preferencesReply{in, defaultPreferences}, s.records.setPreferences(ctx, a.ID, in)
}

// seen clears the app icon badge count once the user has seen their finished jobs.
func (s *Service) seen(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.records.clearUnread(ctx, a.ID)
}
