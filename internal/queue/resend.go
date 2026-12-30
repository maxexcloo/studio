package queue

import (
	"time"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
)

// RefusalLimit is how long Studio sends a request again while Radiance refuses it, longer than
// Radiance takes to load a model; past it the job fails with Radiance's last refusal.
const RefusalLimit = 15 * time.Minute

// refusalDelay is the first wait after Radiance finds no memory to load a model, doubling with each
// of refusalTries refusals: ten minutes in all, past the five an idle model of another app keeps a
// card for.
var refusalDelay = 20 * time.Second

const refusalTries = 5

// Resend reports how long to wait before sending a refused request again, given how many times
// Radiance has refused to load the model: while it loads the model, is busy or can't be reached,
// after its Retry-After, or refusalTries times, each wait twice the last, while the load finds no
// memory, as every try may unload a model that is working.
func Resend(err error, refusals int) (time.Duration, bool) {
	if fleet.MemoryWait(err) {
		return refusalDelay << refusals, refusals < refusalTries
	}
	return radiance.Again(err)
}
