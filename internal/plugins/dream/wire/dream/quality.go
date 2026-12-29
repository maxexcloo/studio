package wire

import (
	"slices"
)

// Marks are one image's marks, from 1 (ruined) to 10 (faultless).
type Marks struct {
	Artefacts float64 `json:"artefacts"`
	Anatomy   float64 `json:"anatomy"`
	// Placement is 0 on images checked before it was marked.
	Placement   float64 `json:"placement"`
	Lettering   float64 `json:"lettering"`
	Sharpness   float64 `json:"sharpness"`
	Composition float64 `json:"composition"`
	Adherence   float64 `json:"adherence"`
}

func (m Marks) list() []float64 {
	return []float64{m.Artefacts, m.Anatomy, m.Lettering, m.Sharpness, m.Composition, m.Adherence}
}

// Mean is the mean of the marks, leaving placement out so it doesn't move Dream's model weights.
func (m Marks) Mean() float64 {
	var sum float64
	for _, v := range m.list() {
		sum += v
	}
	return sum / 6
}

func (m Marks) Valid() bool {
	return !slices.ContainsFunc(append(m.list(), m.Placement), func(v float64) bool { return v < 1 || v > 10 })
}

// ModelQuality is a model's average marks over the report's days.
type ModelQuality struct {
	Model     string  `json:"model"`
	ModelName string  `json:"modelName"`
	Checked   int     `json:"checked"`
	Overall   float64 `json:"overall"`
	Marks
	// Findings are the settings that marked apart on this model.
	Findings []QualityFinding `json:"findings"`
	// Faults are its images' worst placement faults, worst first, at most three.
	Faults []string `json:"faults"`
}

// QualityFinding says the images of one kind marked Gap higher than the rest: those made
// without LoRAs ("no-loras") or with them ("loras"), at about a megapixel ("small") or more
// ("large"), from a prompt under a hundred words ("short") or longer ("long").
type QualityFinding struct {
	Better string  `json:"better"`
	Gap    float64 `json:"gap"`
	Of     int     `json:"of"`
	Others int     `json:"others"`
}

type QualityAnswer struct {
	Models   []ModelQuality `json:"models"`
	Steering bool           `json:"steering"`
}
