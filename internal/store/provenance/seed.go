package provenance

import (
	"bytes"
	"encoding/json"
	"strconv"
)

// exact is the largest whole number a browser's own numbers hold exactly.
const exact = 1<<53 - 1

// Seed is a run's seed, any unsigned number. JavaScript rounds one above exact, so its JSON is text there and a
// number below, and either is read back.
type Seed uint64

func (s Seed) String() string { return strconv.FormatUint(uint64(s), 10) }

func (s Seed) MarshalJSON() ([]byte, error) {
	if s > exact {
		return []byte(`"` + s.String() + `"`), nil
	}
	return []byte(s.String()), nil
}

func (s *Seed) UnmarshalJSON(raw []byte) error {
	if bytes.Equal(raw, []byte("null")) {
		return nil
	}
	if len(raw) > 0 && raw[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return err
		}
		raw = []byte(text)
	}
	var n uint64
	if err := json.Unmarshal(raw, &n); err != nil {
		return err
	}
	*s = Seed(n)
	return nil
}

func (Seed) TypeScript() string { return "number | string" }

// Stored is the settings as an item keeps them, whose seed is always a number.
func (s Settings) Stored() ([]byte, error) {
	return json.Marshal(struct {
		Settings
		Seed *uint64 `json:"seed,omitempty"`
	}{s, (*uint64)(s.Seed)})
}
