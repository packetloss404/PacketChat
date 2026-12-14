-- Indexes for foreign keys and hot read paths that had none.
--
-- usage_records had no index beyond its primary key, so the agent run detail
-- poll (every 2.5s while a run is open), the run history list, and the admin
-- usage page each scanned the whole table, and every agent_runs or
-- conversation_runs delete (retention cleanup, conversation delete) scanned it
-- once per row to apply ON DELETE SET NULL. The other foreign keys below have
-- the same cascade cost on their parents.
--
-- These are plain CREATE INDEX statements: the migration runner wraps each file
-- in a transaction, which rules out CONCURRENTLY. Each one briefly blocks writes
-- to its table while it builds, which is quick at the scale of a private
-- deployment; on a large database apply this migration in a quiet window.

create index if not exists usage_records_agent_run_id_idx
  on usage_records (agent_run_id)
  where agent_run_id is not null;

create index if not exists usage_records_conversation_run_id_idx
  on usage_records (conversation_run_id)
  where conversation_run_id is not null;

create index if not exists usage_records_created_at_idx
  on usage_records (created_at desc);

create index if not exists conversation_runs_conversation_id_idx
  on conversation_runs (conversation_id);

create index if not exists attachments_message_id_idx
  on attachments (message_id)
  where message_id is not null;

create index if not exists agent_runs_conversation_id_idx
  on agent_runs (conversation_id)
  where conversation_id is not null;

-- Run history: `where agent_id = ? and owner_user_id = ? order by created_at desc limit 25`.
create index if not exists agent_runs_agent_owner_created_idx
  on agent_runs (agent_id, owner_user_id, created_at desc);

create index if not exists retrieval_runs_knowledge_base_id_idx
  on retrieval_runs (knowledge_base_id)
  where knowledge_base_id is not null;

-- The sidebar's conversation list, newest first, excluding archived chats.
create index if not exists conversations_owner_recent_idx
  on conversations (owner_user_id, updated_at desc)
  where archived_at is null;
