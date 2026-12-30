package models

// Roles are Studio's model for each role, Administration › Models: config.Models as it stands now.
// Its fields match config.Models's, so one converts to the other.
type Roles struct {
	ImageFast, ImageQuality, VideoFast, VideoQuality string
	Text, BackgroundText                             string
	Vision, Embedding, Mask                          string
}

// SetRoles sets Studio's models as it starts and as an administrator changes them.
func (s *Store) SetRoles(m Roles) { s.roles.Store(&m) }

// Roles are Studio's models now; ok is false where nothing has set them.
func (s *Store) Roles() (m Roles, ok bool) {
	if set := s.roles.Load(); set != nil {
		return *set, true
	}
	return m, false
}

// RenameRoles has the models named take their new names, as their saved settings did.
func (s *Store) RenameRoles(names map[string]string) {
	m, ok := s.Roles()
	if !ok {
		return
	}
	for _, model := range []*string{&m.ImageFast, &m.ImageQuality, &m.VideoFast, &m.VideoQuality, &m.Text, &m.BackgroundText, &m.Vision, &m.Embedding, &m.Mask} {
		if name := names[*model]; name != "" {
			*model = name
		}
	}
	s.SetRoles(m)
}
