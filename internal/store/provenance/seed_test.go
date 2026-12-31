package provenance

import (
	"encoding/json"
	"testing"
)

func TestASeedABrowserWouldRoundIsText(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]string{
		"0": "0", "9007199254740991": "9007199254740991",
		"9007199254740992":     `"9007199254740992"`,
		"18446744073709551615": `"18446744073709551615"`,
	} {
		for _, given := range []string{text, `"` + text + `"`} {
			var s Settings
			if err := json.Unmarshal([]byte(`{"seed":`+given+`}`), &s); err != nil || s.Seed == nil || s.Seed.String() != text {
				t.Errorf("%s was read as %v: %v", given, s.Seed, err)
				continue
			}
			if out, err := json.Marshal(s); err != nil || string(out) != `{"seed":`+want+`}` {
				t.Errorf("%s is written %s, want %s: %v", given, out, want, err)
			}
			if out, err := s.Stored(); err != nil || string(out) != `{"seed":`+text+`}` {
				t.Errorf("%s is stored as %s: %v", given, out, err)
			}
			if out := s.Fields("image", ProviderRadiance)["seed"]; string(out) != text {
				t.Errorf("Radiance is sent %s for %s", out, text)
			}
		}
	}
	for _, given := range []string{`"twelve"`, `""`, "-1", `"-1"`, "1.5", "18446744073709551616"} {
		var s Settings
		if err := json.Unmarshal([]byte(`{"seed":`+given+`}`), &s); err == nil {
			t.Errorf("%s was read as %v", given, s.Seed)
		}
	}
	var none Settings
	if err := json.Unmarshal([]byte(`{"seed":null}`), &none); err != nil || none.Seed != nil {
		t.Errorf("null was read as %v: %v", none.Seed, err)
	}
}
