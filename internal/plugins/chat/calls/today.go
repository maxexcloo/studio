package calls

import (
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// todayTool gives the day where the person is to a model that asks for it. Told with every message, the day set the
// scenes of requests that said nothing of one, so nothing else a reply's model is sent says it.
const todayTool = "today"

var todayDefinition = radiance.ChatTool{Type: "function", Function: radiance.ToolDefinition{Name: todayTool,
	Description: "The date and time where the person is, which nothing else tells you. Call it only to work out a time they name, such as yesterday or last month.",
	Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`)}}

func today(now time.Time) map[string]string {
	return map[string]string{"date": now.Format(time.DateOnly), "day": now.Weekday().String(), "time": now.Format("15:04")}
}
