-- Display settings: True Black becomes the Black colour scheme, the theme owns its corners and
-- Relaxed animations run as Standard, the unset default.
UPDATE account_preferences SET value=json_set(value,'$.appearance.colourScheme','black')
  WHERE value->>'$.appearance.trueBlack' AND value->>'$.appearance.colourScheme'='dark';
UPDATE account_preferences SET value=json_remove(value,'$.appearance.motion')
  WHERE value->>'$.appearance.motion'='relaxed';
UPDATE account_preferences SET value=json_remove(value,'$.appearance.corners','$.appearance.trueBlack')
  WHERE json_type(value,'$.appearance') IS NOT NULL;
