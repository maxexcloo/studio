package fleet

import (
	"errors"
	"fmt"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// loadFailed is why a run fails whose model couldn't load for a reason of its own.
var loadFailed = radiance.LoadFailure("load_failed")

// MemoryWait reports a run that failed only because its model couldn't load beside what other
// models hold: Radiance refusing the load, finding too little memory, or holding it waiting for
// memory past HoldLimit or LoadFailLimit. Another try may well succeed once that memory is freed.
// A load that found no memory with no other model holding any fails as loadFailed instead (HoldReason).
func MemoryWait(err error) bool {
	return HostMemory(err) || cardMemory(err)
}

// HostMemory reports a MemoryWait for the machine's own memory.
func HostMemory(err error) bool {
	held, ok := errors.AsType[HeldError](err)
	return radiance.Refused(err) || ok && (held.Why == WaitingForMemory || held.Why == radiance.LoadRefusal)
}

// cardMemory reports a MemoryWait for a graphics card's.
func cardMemory(err error) bool {
	const code = "insufficient_memory"
	response, answered := errors.AsType[*radiance.HTTPError](err)
	held, ok := errors.AsType[HeldError](err)
	return answered && response.Code == code || ok && (held.Why == WaitingForCard || held.Why == radiance.LoadFailure(code))
}

// HoldPoll is how often Studio asks Radiance why it holds a request it hasn't started, and LoadPoll
// how often once there is a reason, as a load moves on in seconds; HoldLimit is how long a request
// may be held for a reason, such as its model loading, before it fails with it.
const (
	HoldPoll  = 15 * time.Second
	LoadPoll  = 2 * time.Second
	HoldLimit = 15 * time.Minute
)

// WaitingForCard and WaitingForMemory are a request held while its model waits for room to load, on
// a graphics card or in the machine's memory.
const (
	WaitingForCard   = "Waiting for a Graphics Card"
	WaitingForMemory = "Waiting for Memory"
)

// LoadFailLimit is how many times in one hold Studio may find the model's load failed before the
// run fails with it: Radiance tries a failed load again every 15 seconds while a request waits,
// unloading the other models each time, so the request is withdrawn rather than left to wait. One
// withdrawn for memory is sent again later (the queue's Reporter.Rest), then withdrawn at the first failed load.
const LoadFailLimit = 4

// HeldError is a run Studio stopped once Radiance had held it HoldLimit for why, or, with Failed,
// once the model's load had kept failing with why.
type HeldError struct {
	Why    string
	Failed bool
}

func (e HeldError) Error() string {
	if e.Failed {
		return e.Why
	}
	return fmt.Sprintf("%s for %.0f minutes, so Studio stopped waiting", e.Why, HoldLimit.Minutes())
}
