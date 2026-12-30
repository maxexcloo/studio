package accounts

import "github.com/maxexcloo/studio/internal/events"

// AccessChange is an account or group whose access changed.
type AccessChange struct {
	AccountID int64  `json:"accountId"`
	GroupID   string `json:"groupId"`
}

var (
	AccountChanged = events.Of[AccessChange]("account.changed")
	GroupChanged   = events.Of[AccessChange]("group.changed")
	GroupDefault   = events.Of[AccessChange]("group.default")
	SessionRevoked = events.Of[events.Removed]("session.revoked")
)
