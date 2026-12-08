-- A job Studio sent again after a restart, its own or Radiance's; it is sent again only once.
ALTER TABLE jobs ADD COLUMN resubmitted INTEGER NOT NULL DEFAULT 0;
