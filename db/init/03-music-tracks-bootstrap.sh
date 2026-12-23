#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" <<'EOSQL'
\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS managers;
REVOKE ALL ON SCHEMA managers FROM PUBLIC;
GRANT USAGE ON SCHEMA managers TO fraktal_app;

CREATE TABLE IF NOT EXISTS managers.music_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name text NOT NULL,
  artist text NOT NULL,
  title text NOT NULL,
  genre text NOT NULL,
  uploaded_by uuid REFERENCES managers.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT music_tracks_file_name_key UNIQUE (file_name),
  CONSTRAINT music_tracks_file_name_format CHECK (
    file_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]mp3$'
  ),
  CONSTRAINT music_tracks_artist_valid CHECK (
    length(btrim(artist)) > 0 AND length(artist) <= 200
  ),
  CONSTRAINT music_tracks_title_valid CHECK (
    length(btrim(title)) > 0 AND length(title) <= 200
  ),
  CONSTRAINT music_tracks_genre_valid CHECK (
    genre IN (
      'Heavy Metal',
      'Thrash Metal',
      'Black Metal',
      'Black/Thrash Metal',
      'Glam',
      'Hard Rock'
    )
  )
);

CREATE INDEX IF NOT EXISTS music_tracks_created_at_idx
  ON managers.music_tracks (created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON managers.music_tracks TO fraktal_app;
EOSQL
