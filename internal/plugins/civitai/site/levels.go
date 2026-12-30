package site

import (
	"strconv"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Civitai's rating levels: PG 1, PG-13 2, R 4, X 8 and XXX 16. Accounts without uncensored
// access see PG and PG-13 only.
const SafeLevels = 1 | 2

// RatingLevels reads the requested rating levels, limited to what the account may see.
func RatingLevels(raw string, a accounts.Account) (int, bool) {
	allowed := 31
	if !a.Access.Features["uncensoredModels"] {
		allowed = SafeLevels
	}
	if raw == "" {
		return allowed, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 31 || n&allowed == 0 {
		return 0, false
	}
	return n & allowed, true
}

// LevelBits reads Civitai's rating level, a bit or an older name, as rating level bits.
func LevelBits(level string) int {
	switch level {
	case "None":
		return 1
	case "Soft":
		return 2
	case "Mature":
		return 4
	case "X":
		return 8
	}
	n, err := strconv.Atoi(level)
	if err != nil || n < 0 {
		return 0
	}
	return n
}
