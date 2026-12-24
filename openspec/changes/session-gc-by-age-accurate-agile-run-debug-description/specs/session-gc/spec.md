# Spec Delta

## Purpose

Age-based collection of orphaned Taskflow child session transcripts: a dry-run-by-default GC that deletes only
`tf-` child transcripts older than a threshold, never interactive uuid sessions, with a per-file safety re-check,
symlink safety and count reporting.

## ADDED Requirements

### Requirement: The GC deletes nothing unless deletion is explicitly requested

The GC SHALL run in dry-run mode by default, reporting what it would delete without deleting it, and SHALL delete
only when invoked with `--apply`. The age threshold SHALL default to 7 days and be overridable with `--days N`; the
scanned root SHALL be overridable with `--dir`.

#### Scenario: Dry-run reports without deleting

- **GIVEN** a scan directory holding one aged `tf-` transcript
- **WHEN** the GC runs without `--apply`
- **THEN** it reports the file as a deletion candidate and the file still exists afterwards

#### Scenario: --apply deletes the aged candidate

- **GIVEN** a scan directory holding one aged `tf-` transcript
- **WHEN** the GC runs with `--apply`
- **THEN** the file is removed and the report counts it as deleted

#### Scenario: --days moves the cutoff

- **GIVEN** a transcript aged 3 days and one aged 12 hours
- **WHEN** the GC runs with `--apply --days 1`
- **THEN** the 3-day transcript is a deletion candidate and the 12-hour transcript is not

### Requirement: Only tf- child transcripts are eligible for deletion

The GC SHALL read a transcript's session id as the filename segment between the timestamp and the `.jsonl` suffix,
and SHALL treat only ids starting with `tf-` as deletable. Interactive sessions carry uuid ids and SHALL never be
deleted: any file whose id does not start with `tf-` SHALL be left untouched regardless of age.

#### Scenario: An aged tf- child is deleted

- **GIVEN** a file `<timestamp>_tf-run1-phase-a-lz4-9f3a2c.jsonl` whose header id matches the filename id and whose
  timestamp is older than the threshold
- **WHEN** the GC runs with `--apply`
- **THEN** the file is deleted

#### Scenario: An aged uuid session is untouched

- **GIVEN** a file whose embedded session id is a uuid and whose timestamp is older than the threshold
- **WHEN** the GC runs with `--apply`
- **THEN** the file still exists and is counted as kept

#### Scenario: A fresh tf- child is untouched

- **GIVEN** a file whose embedded session id starts with `tf-` but whose timestamp is newer than the threshold
- **WHEN** the GC runs with `--apply`
- **THEN** the file still exists

### Requirement: Every deletion is re-verified against the file content

Before deleting, the GC SHALL re-check that the filename matches the transcript pattern and that the first JSONL
line parses as an object with `type === "session"` whose `id` equals the session id taken from the filename. A file
failing either check SHALL be skipped and counted as skipped, never deleted.

#### Scenario: A malformed first line is skipped

- **GIVEN** an aged file named with a `tf-` id whose first line is not valid JSON, or parses without `type: "session"`
- **WHEN** the GC runs with `--apply`
- **THEN** the file is skipped and still exists

#### Scenario: A header id that does not match the filename is skipped

- **GIVEN** an aged `tf-`-named file whose first line is a session header carrying a different id
- **WHEN** the GC runs with `--apply`
- **THEN** the file is skipped and still exists

### Requirement: The GC never follows symlinks

While scanning, the GC SHALL skip symlinked entries: it SHALL neither delete through a symlink nor descend into a
symlinked directory.

#### Scenario: A symlink is skipped

- **GIVEN** a scan directory containing a symlink whose name matches the transcript pattern
- **WHEN** the GC runs with `--apply`
- **THEN** the symlink target is untouched and the symlink is counted as skipped

### Requirement: Every run reports counts and a success exit status

The GC SHALL report how many files were scanned, deleted (or would-be-deleted in dry-run), kept and skipped. It
SHALL exit 0 on success, including a run with nothing to do, and nonzero on a real error.

#### Scenario: Counts are reported in both modes

- **GIVEN** a fixture directory with one deletable, one kept and one skipped file
- **WHEN** the GC runs in dry-run and then with `--apply`
- **THEN** each run prints its scanned/deleted/kept/skipped counts and exits 0