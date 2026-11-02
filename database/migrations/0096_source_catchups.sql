-- A day the machine was offline (or its DNS was) leaves a hole no later schedule fills: sources.catchup
-- looks back over the past few days, re-fetches once for every empty day it finds, and remembers the day
-- here so a hole is made up for once rather than on every run.
CREATE TABLE source_catchups (
  day date PRIMARY KEY,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  -- collected: fetched, waiting for the sweep to analyse the new articles before the day is re-seated.
  -- done:      re-seated, nothing left to do for that day.
  -- failed:    the re-fetch stored nothing (the feed no longer carries that day); retried a few times.
  state text NOT NULL DEFAULT 'collected' CHECK (state IN ('collected', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 1,
  sources integer NOT NULL DEFAULT 0,
  created integer NOT NULL DEFAULT 0,
  error text
);
