package capability

import (
	"cmp"
	"slices"

	"github.com/maxexcloo/studio/internal/store/settings"
)

// Speeds are the two classes people choose generation models by, fastest first.
var Speeds = []string{settings.SpeedFast, settings.SpeedQuality}

// Tiers are the finer steps within the Speeds, fastest first, that Studio's own choices rank by.
var Tiers = []string{"turbo", "fast", "standard", "quality"}

// SpeedOf is the class a tier belongs to: turbo and fast are Fast, standard and quality are
// Quality; anything else is neither. Nothing else maps one to the other.
func SpeedOf(tier string) string {
	switch slices.Index(Tiers, tier) {
	case 0, 1:
		return settings.SpeedFast
	case 2, 3:
		return settings.SpeedQuality
	}
	return ""
}

// Tier is where the model ranks within its Speed, from its step count: steps when a request sets
// them, else its fixed or default ones. Up to 4 steps is turbo, up to 16 fast and more quality; a
// model without a step count is standard. A stated Speed wins over the count: one that suggests the
// other class ranks nearest it.
func (c Set) Tier(steps int) string {
	tier := c.stepTier(steps)
	switch {
	case c.Speed == "" || SpeedOf(tier) == c.Speed:
		return tier
	case c.Speed == settings.SpeedFast:
		return "fast"
	}
	return "standard"
}

func (c Set) stepTier(steps int) string {
	switch steps = cmp.Or(steps, c.FixedSteps, c.DefaultSteps); {
	case steps <= 0:
		return "standard"
	case steps <= 4:
		return "turbo"
	case steps <= 16:
		return "fast"
	}
	return "quality"
}

// Distilled reports whether the model runs at the few steps, or the one count, it was trained for,
// whatever its Speed: a slow model may still take few steps.
func (c Set) Distilled(steps int) bool {
	return c.FixedSteps > 0 || SpeedOf(c.stepTier(steps)) == settings.SpeedFast
}

// classed sets a generation model's Speed: the one stated, else its step count's.
func (c Set) classed(stated string) Set {
	c.Speed = ""
	switch {
	case !c.Generates():
	case slices.Contains(Speeds, stated):
		c.Speed = stated
	default:
		c.Speed = SpeedOf(c.stepTier(0))
	}
	return c
}
