-- Ranges and pages by time alone, such as the daily chart, without reading every record.
CREATE INDEX records_by_time ON records (deleted, occurred_at DESC, ref DESC);
