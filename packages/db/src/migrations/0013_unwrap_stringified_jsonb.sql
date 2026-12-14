-- Repair jsonb values that were stored as JSON strings instead of objects.
--
-- Until 0.2.0 most writes used `${JSON.stringify(value)}::jsonb`. postgres.js
-- types that parameter as jsonb and serialises it again, so Postgres stored a
-- JSON *string* whose text is the intended object (`"{\"a\":1}"` rather than
-- `{"a":1}`). Publishing an agent could encode the spec more than once.
-- Application code now writes with `sql.json(...)`; this migration converts the
-- rows written before that change.
--
-- Two shapes are repaired:
--   1. A string whose text parses as a JSON object or array is replaced by that
--      value; a value encoded several times is decoded until it is not a string.
--      Strings that do not parse as an object or array are left untouched, so a
--      column that intentionally stores a plain string is not changed.
--   2. Columns that were also updated with `column || ${patch}` turned a string
--      plus an object into an array such as `["{...}", {"error": "..."}]`. For
--      the four columns written that way, an array that contains at least one
--      such encoded-object string and otherwise only objects is merged back into
--      one object, left to right, which is what the original update intended.
--
-- The migration only rewrites rows that match these shapes and is safe to
-- re-run. It scans every jsonb column, so on a large deployment run it in a
-- quiet window and take the usual pre-upgrade backup first.

create or replace function pg_temp.packetchat_try_jsonb(input text)
returns jsonb
language plpgsql
immutable
as $$
begin
  return input::jsonb;
exception when others then
  return null;
end;
$$;

-- Decode a string-wrapped value until it is no longer a string. Returns the
-- object or array it encodes, or null when the value is not an encoded
-- object/array (which leaves genuine string values alone).
create or replace function pg_temp.packetchat_unwrap(value jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  current jsonb := value;
  depth integer := 0;
begin
  while current is not null and jsonb_typeof(current) = 'string' and depth < 8 loop
    current := pg_temp.packetchat_try_jsonb(current #>> '{}');
    depth := depth + 1;
  end loop;
  if depth = 0 or current is null or jsonb_typeof(current) not in ('object', 'array') then
    return null;
  end if;
  return current;
end;
$$;

do $$
declare
  col record;
begin
  for col in
    select c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = current_schema()
      and c.data_type = 'jsonb'
      and t.table_type = 'BASE TABLE'
  loop
    execute format(
      'update %I set %I = pg_temp.packetchat_unwrap(%I)
       where jsonb_typeof(%I) = ''string''
         and pg_temp.packetchat_unwrap(%I) is not null',
      col.table_name, col.column_name, col.column_name, col.column_name, col.column_name
    );
  end loop;
end;
$$;

create or replace function pg_temp.packetchat_merge_concat(value jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  element jsonb;
  decoded jsonb;
  merged jsonb := '{}'::jsonb;
  saw_encoded boolean := false;
begin
  if jsonb_typeof(value) <> 'array' or jsonb_array_length(value) = 0 then
    return null;
  end if;
  for element in select e from jsonb_array_elements(value) as e loop
    if jsonb_typeof(element) = 'object' then
      merged := merged || element;
    elsif jsonb_typeof(element) = 'string' then
      decoded := pg_temp.packetchat_unwrap(element);
      if decoded is null or jsonb_typeof(decoded) <> 'object' then
        return null;
      end if;
      merged := merged || decoded;
      saw_encoded := true;
    else
      return null;
    end if;
  end loop;
  if not saw_encoded then
    return null;
  end if;
  return merged;
end;
$$;

update agent_run_steps
set output = pg_temp.packetchat_merge_concat(output)
where jsonb_typeof(output) = 'array'
  and pg_temp.packetchat_merge_concat(output) is not null;

update attachments
set metadata = pg_temp.packetchat_merge_concat(metadata)
where jsonb_typeof(metadata) = 'array'
  and pg_temp.packetchat_merge_concat(metadata) is not null;

update knowledge_documents
set source_metadata = pg_temp.packetchat_merge_concat(source_metadata)
where jsonb_typeof(source_metadata) = 'array'
  and pg_temp.packetchat_merge_concat(source_metadata) is not null;

update knowledge_chunks
set metadata = pg_temp.packetchat_merge_concat(metadata)
where jsonb_typeof(metadata) = 'array'
  and pg_temp.packetchat_merge_concat(metadata) is not null;

-- Publishing built the manifest as `{ spec }` from a draft spec that was itself
-- string-encoded, so after the top-level pass the manifest is an object whose
-- `spec` key still holds a string. Runs copy the manifest into
-- resolved_manifest. Decode that one nested key as well.
update agent_versions
set manifest = jsonb_set(manifest, '{spec}', pg_temp.packetchat_unwrap(manifest->'spec'))
where jsonb_typeof(manifest) = 'object'
  and jsonb_typeof(manifest->'spec') = 'string'
  and pg_temp.packetchat_unwrap(manifest->'spec') is not null;

update agent_runs
set resolved_manifest = jsonb_set(resolved_manifest, '{spec}', pg_temp.packetchat_unwrap(resolved_manifest->'spec'))
where jsonb_typeof(resolved_manifest) = 'object'
  and jsonb_typeof(resolved_manifest->'spec') = 'string'
  and pg_temp.packetchat_unwrap(resolved_manifest->'spec') is not null;
