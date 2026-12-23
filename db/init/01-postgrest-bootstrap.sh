#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v db_name="$POSTGRES_DB" \
  -v authenticator_password="$POSTGREST_AUTHENTICATOR_PASSWORD" <<'EOSQL'
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD :'authenticator_password';
CREATE ROLE web_anon NOLOGIN;
GRANT web_anon TO authenticator;
GRANT CONNECT ON DATABASE :"db_name" TO authenticator, web_anon;
CREATE SCHEMA api;
GRANT USAGE ON SCHEMA api TO web_anon;
CREATE VIEW api.health AS SELECT 1::integer AS ok;
GRANT SELECT ON api.health TO web_anon;
EOSQL
