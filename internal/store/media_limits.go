package store

import (
	"errors"
	"strings"
)

const (
	MaxTitle = 240
	MaxNotes = 16 << 10
	MaxIssue = 4 << 10
)

var ErrDetails = errors.New("Provide a title or notes within their length limits")
var ErrIssue = errors.New("Describe the issue in under 4 KiB")

// CheckDetails checks a title and notes edit, of which at least one is given.
func CheckDetails(title, notes *string) error {
	if title == nil && notes == nil || title != nil && len(*title) > MaxTitle || notes != nil && len(*notes) > MaxNotes {
		return ErrDetails
	}
	return nil
}

// CleanIssue trims a reported issue and checks its length.
func CleanIssue(issue string) (string, error) {
	issue = strings.TrimSpace(issue)
	if issue == "" || len(issue) > MaxIssue {
		return "", ErrIssue
	}
	return issue, nil
}
