-- Smoke Test goes, with the runs asked for and those that ended, and with what only it measured of a run.
DELETE FROM benchmark_runs WHERE suite = 'media';
ALTER TABLE benchmark_runs DROP COLUMN load_seconds;
ALTER TABLE benchmark_runs DROP COLUMN seconds;
ALTER TABLE benchmark_runs DROP COLUMN bytes;
