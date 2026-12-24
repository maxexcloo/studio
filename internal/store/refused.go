package store

import (
	"database/sql/driver"

	"modernc.org/sqlite"

	"github.com/maxexcloo/studio/internal/safety"
)

// `refused(prompt)` is whether Studio refuses the prompt for sexualising anyone not clearly an
// adult, so what Taste and Dream learn from leaves it out.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("refused", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		prompt, _ := args[0].(string)
		return safety.Refused(prompt), nil
	})
}
