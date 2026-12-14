import { getSql, recordAuditEvent } from "@packetchat/db";
import { getProviderAdapter, isUnsupportedModelDiscovery, normalizeFetchError, type ProviderModelSnapshot } from "@packetchat/providers";
import { requireAdminOrJson } from "../../../../../lib/admin-auth";
import { jsonError, jsonOk } from "../../../../../lib/http";
import { resolveProviderAccountOrJson } from "../../../../../lib/providers";
import { providerRateLimit } from "../../../../../lib/rate-limit";
import type { JSONValue } from "postgres";

function toJsonValue(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

function providerListStatus(code: string) {
  if (code === "provider_request_timeout") return 504;
  if (code === "provider_network_error") return 503;
  return 502;
}

export async function POST(request: Request, context: { params: Promise<{ providerId: string }> }) {
  const admin = await requireAdminOrJson(request.headers);
  if (admin instanceof Response) return admin;
  const rateLimited = await providerRateLimit(request, admin.id);
  if (rateLimited) return rateLimited;

  const { providerId } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body?.providerAccountId) return jsonError("providerAccountId is required", 400);

  const sql = getSql();
  const accountResult = await resolveProviderAccountOrJson(String(body.providerAccountId), { includeDisabled: true });
  if ("error" in accountResult) return accountResult.error;
  const runtimeAccount = accountResult.account;
  if (runtimeAccount.provider !== providerId) return jsonError("Provider mismatch", 400);

  const adapter = getProviderAdapter(runtimeAccount.provider);
  let models: ProviderModelSnapshot[];
  try {
    models = await adapter.listModels(runtimeAccount);
    if (models.length === 0) throw new Error("Provider returned no models; existing model choices were preserved");
  } catch (error) {
    const normalized = normalizeFetchError(error, runtimeAccount.provider);
    await recordAuditEvent({
      actorUserId: admin.id,
      action: "provider.models.synced",
      outcome: "failure",
      targetType: "provider_account",
      targetId: String(body.providerAccountId),
      metadata: {
        provider: runtimeAccount.provider,
        code: normalized.code,
        providerStatus: normalized.status,
        retryable: normalized.retryable
      }
    });

    if (isUnsupportedModelDiscovery(error)) {
      return jsonError("Provider model discovery is not supported for this account", 501, {
        code: "provider_model_discovery_unsupported",
        provider: runtimeAccount.provider,
        providerStatus: normalized.status,
        retryable: false
      });
    }

    return jsonError("Provider model listing failed", providerListStatus(normalized.code), {
      code: normalized.code,
      provider: runtimeAccount.provider,
      providerStatus: normalized.status,
      retryable: normalized.retryable,
      message: normalized.message
    });
  }

  await sql.begin(async (tx) => {
    // Same lock the worker's provider sync takes, so a manual refresh and a
    // background sync for this account apply their read-then-write in turn
    // rather than interleaving (the 0005 unique index stops duplicate rows, the
    // lock keeps the enabled/disabled decisions consistent).
    await tx`select pg_advisory_xact_lock(hashtext(${`packetchat.provider-sync:${String(body.providerAccountId)}`}))`;

    // Retire bindings the provider no longer reports. They are marked
    // `retiredBySync` so the refresh that sees the model again turns it back
    // on; a binding an admin disabled carries no marker and stays off. An empty
    // listing retires nothing: it is far more likely a provider-side problem
    // than every model disappearing, and acting on it would switch off every
    // model at once.
    const discoveredModelIds = [...new Set(models.map((model) => model.id))];
    if (discoveredModelIds.length > 0) {
      await tx`
        update model_account_bindings mab
        set enabled = false,
            provider_model_ref = coalesce(mab.provider_model_ref, '{}'::jsonb) || ${tx.json({ retiredBySync: true })},
            updated_at = now()
        where mab.provider_account_id = ${String(body.providerAccountId)}
          and mab.enabled = true
          and coalesce(
            (select mc.vendor_model_id from model_catalog mc where mc.id = mab.model_catalog_id),
            mab.provider_model_ref->>'id',
            mab.provider_model_ref->>'model',
            mab.provider_model_ref->>'deployment'
          ) <> all(${discoveredModelIds})
      `;
    }

    for (const model of models) {
      const catalogRows = await tx<{ id: string }[]>`
        insert into model_catalog (provider, vendor_model_id, display_name, raw_metadata, updated_at)
        values (${runtimeAccount.provider}, ${model.id}, ${model.displayName}, ${tx.json(toJsonValue(model.raw ?? {}) as JSONValue)}, now())
        on conflict (provider, vendor_model_id) do update set
          display_name = excluded.display_name,
          raw_metadata = excluded.raw_metadata,
          updated_at = now()
        returning id
      `;
      const catalogId = catalogRows[0]!.id;
      const bindingRows = await tx<{ id: string }[]>`
        select id
        from model_account_bindings
        where provider_account_id = ${String(body.providerAccountId)}
          and model_catalog_id = ${catalogId}
        limit 1
      `;
      if (bindingRows[0]) {
        // Keep the binding's enabled flag, except for a binding this route
        // retired earlier because the provider stopped listing it: that one is
        // turned back on now that the model is reported again. An admin who
        // disabled the model (per-binding toggle) leaves no marker, so a
        // refresh never re-enables it.
        await tx`
          update model_account_bindings
          set provider_model_ref = ${tx.json({ id: model.id, displayName: model.displayName } as JSONValue)},
              enabled = case when provider_model_ref->>'retiredBySync' = 'true' then true else enabled end,
              updated_at = now()
          where id = ${bindingRows[0].id}
        `;
      } else {
        await tx`
          insert into model_account_bindings (provider_account_id, model_catalog_id, provider_model_ref)
          values (${String(body.providerAccountId)}, ${catalogId}, ${tx.json({ id: model.id, displayName: model.displayName } as JSONValue)})
          on conflict (provider_account_id, model_catalog_id) where model_catalog_id is not null
          do update set provider_model_ref = excluded.provider_model_ref, updated_at = now()
        `;
      }
    }
  });

  await recordAuditEvent({ actorUserId: admin.id, action: "provider.models.synced", targetType: "provider_account", targetId: String(body.providerAccountId), metadata: { provider: runtimeAccount.provider, count: models.length } });

  return jsonOk({ models });
}
