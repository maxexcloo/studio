package plugin

import (
	"maps"
	"slices"
)

// Reference is where stored data names a model, LoRA, guide or template: a column, a key in a JSON column
// (Key), or a JSON array (Array) of IDs or of objects holding the ID in Field, of the given RefKind when set.
// When what it names takes another name, Library changes it there. A row whose renamed twin already exists
// stays, unless the reference is Merged, when it goes.
type Reference struct {
	// Kind is "model", "lora", "guide" or "template".
	Kind, Table, Column string
	Key, Array, Field   string
	// Where limits it to some of the table's rows.
	RefKind, Where string
	Merged         bool
}

// referring is a plugin, or a part of every Studio, whose tables name models or LoRAs, which References lists.
// It is asked whether the plugin is on or off, so what one that is off keeps still names what it means once it is on again.
type referring interface {
	References() []Reference
}

// references are those of everything registered, A–Z by ID.
func references(registered map[string]Plugin) []Reference {
	var out []Reference
	for _, id := range slices.Sorted(maps.Keys(registered)) {
		if p, ok := registered[id].(referring); ok {
			out = append(out, p.References()...)
		}
	}
	return out
}
