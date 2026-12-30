package browse

import (
	"context"
	"net/url"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// creatorInfo is what Civitai's public API says of a creator: their name as they write it, how
// many models they've shared and their picture, where they have one.
type creatorInfo struct {
	Username   string `json:"username"`
	ModelCount int    `json:"modelCount"`
	Image      string `json:"image,omitempty"`
}

type creatorRef struct {
	Username string `json:"-" path:"username"`
}

// Creator answers one creator by name from Civitai's creators search, which matches names by part.
func (s *Service) Creator(ctx context.Context, _ accounts.Account, in creatorRef) (creatorInfo, error) {
	name := in.Username
	if !creatorName.MatchString(name) {
		return creatorInfo{}, plugin.ToolError{Message: "Name a Civitai creator"}
	}
	var reply struct {
		Items []creatorInfo `json:"items"`
	}
	if err := s.site.Get(ctx, "/creators?"+url.Values{"query": {name}, "limit": {"20"}}.Encode(), &reply); err != nil {
		return creatorInfo{}, site.Failed(err, "Could not load the Civitai creator")
	}
	for _, c := range reply.Items {
		if strings.EqualFold(c.Username, name) {
			c.Image = site.Thumbnail(c.Image)
			return c, nil
		}
	}
	return creatorInfo{}, plugin.Refuse(404, "Civitai has no creator by that name")
}
