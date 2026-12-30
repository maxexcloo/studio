package core

import (
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// SavedSites are the outside sites whose saves Dream makes from and learns from: those Learn From has
// on whose plugin is on too.
func (s *Service) SavedSites(p wire.Personal) []string {
	sites := []string{}
	if p.LearnCivitai && s.Enabled != nil && s.Enabled("civitai") {
		sites = append(sites, "civitai")
	}
	if p.LearnReddit && s.Enabled != nil && s.Enabled("reddit") {
		sites = append(sites, "reddit")
	}
	return sites
}
