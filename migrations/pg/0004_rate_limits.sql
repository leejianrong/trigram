-- TRI-53: fixed-window request counters shared by every Worker or pod. Old windows are deleted as new ones start.
CREATE TABLE rate_limits (
  key          TEXT NOT NULL,
  window_start INTEGER NOT NULL, -- unix seconds
  hits         INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);
