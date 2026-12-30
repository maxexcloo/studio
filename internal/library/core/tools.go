package core

// Collection is a route's kind of record.
type Collection struct {
	Kind string `json:"-" path:"kind"`
}

// ReadAction is the schema of a tool's action: those it takes, quoted, and what each does.
func ReadAction(actions, about string) string {
	return `"action":{"enum":[` + actions + `],"description":"` + about + `"}`
}

// QueryField is the schema of a tool's search.
const QueryField = `"query":{"type":"string","description":"Words to search for."}`
