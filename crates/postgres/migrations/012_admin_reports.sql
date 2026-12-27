-- The review queue lists open reports first, then pages by stable id.
CREATE INDEX reports_priority ON reports((status='open') DESC,id);
