package civitai

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// creatorInfo is what Civitai's public API says of a creator: their name as they write it, how
// many models they've shared and their picture, where they have one.
type creatorInfo struct {
	Username   string `json:"username"`
	ModelCount int    `json:"modelCount"`
	Image      string `json:"image,omitempty"`
}

// creator answers one creator by name from Civitai's creators search, which matches names by part.
func (s *service) creator(w http.ResponseWriter, r *http.Request, _ store.Account) {
	name := r.PathValue("username")
	if !creatorName.MatchString(name) {
		plugin.Problem(w, 400, "Name a Civitai creator")
		return
	}
	var reply struct {
		Items []creatorInfo `json:"items"`
	}
	if err := s.get(r.Context(), "/creators?"+url.Values{"query": {name}, "limit": {"20"}}.Encode(), &reply); err != nil {
		failed(w, err, "Could not load the Civitai creator")
		return
	}
	for _, c := range reply.Items {
		if strings.EqualFold(c.Username, name) {
			c.Image = thumbnail(c.Image)
			plugin.JSON(w, 200, c)
			return
		}
	}
	plugin.Problem(w, 404, "Civitai has no creator by that name")
}
