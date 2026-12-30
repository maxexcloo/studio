package database

var (
	AppliedMigrations = appliedMigrations
	FileURI           = sqliteFileURI
)

// CopiesBeside lists the copies beside the database at path, newest first.
func CopiesBeside(path string) ([]string, error) { return (&DB{path: path}).copies() }
