# Usage tracking and billing

Every paid provider call is saved with the customer it was for. Written 31 December 2026 from
[treg's integration guide](https://treg.to/integrate.md) and Polar's event ingestion reference.
Nothing here has been applied, deployed or switched on.

## What happens on a paid call

1. The spend gate reserves the call's highest price against the workspace's daily cap.
2. `lib/treg/client.ts` is the only code that talks to treg. It sends `X-Treg-Meta: customer=<workspace id>, feature=<action>`. Our code sets the tag, never a model. A call that names neither a workspace nor `internal` is refused before it is sent.
3. The cost is saved to `provider_usage` under treg's call id. Rows hold amounts and labels, never what was searched for.
4. Direct provider calls are saved to the same table under our own event id, once they settle.
5. A call whose cost we never learn counts against the cap at its estimate and is not billed.

If saving fails, the customer still gets their answer. The call id is logged, and the daily check finds the gap for treg calls. There is no such check for direct calls.

With `TREG_TOKEN` set, all five providers go through treg on the team's own keys, and the Worker needs no provider key:

| Provider | How | Without `TREG_TOKEN` |
| --- | --- | --- |
| Exa, Crawl4AI | treg catalog ids | Off |
| AnyAPI (X only) | treg catalog id | Direct, with `ANYAPI_API_KEY` |
| Firecrawl | Its own URL, relayed: `https://treg.to/call/https://api.firecrawl.dev/...` | Direct, with `FIRECRAWL_API_KEY` |
| DataForSEO | Its own URL, relayed | Direct, with its login |

Relaying a provider's own URL keeps every option the provider has. Firecrawl's date filter and Alexandria, and DataForSEO's AI answers, are missing or cut down in treg's catalog. treg takes no fee on own keys. If treg is down, all five stop; removing `TREG_TOKEN` sends the last three direct again.

To add another provider, add its key in treg and wrap its client's fetch in `providerFetch` (`lib/treg/client.ts`). No new MCP server is needed.

`cost_micro` is what the provider's work cost. `charged_micro` is what treg took from its balance, and is empty when treg used our own key. Bill from the first.

## The daily check

`functions/tregusage.ts` runs at 03:10 UTC and returns counts and amounts only.

- It compares treg's 30-day charges per customer with ours. `missingMicro` above zero means a charge we never saved.
- `unattributedMicro` is untagged spend. It also includes anything a person spends by hand on the same treg team, so use a separate treg team for the product to keep it at zero.

It does not watch the treg balance. Turn on auto top-up: with an empty balance, calls billed to treg fail.

## Charging for it

Polar gets one `provider_usage` event per call, with `cost_micro`, `calls`, `feature` and `provider`. The price, markup and any included amount are set on the Polar meter, not in code. Polar ignores a repeated id, so a re-run cannot charge twice.

Only workspaces with an active or past-due subscription are billed, for calls made after they subscribed. Trial usage is closed off as free each day, so calls in the last hours before a trial converts can still be billed.

## Switching it on

1. Rehearse, then apply `0010_billing.sql` and `0024_provider_usage.sql`.
2. Set `TREG_TOKEN` as a Worker secret. Use a token that belongs to the product's team.
3. In Neon, set `TREG_TOKEN`, `TREG_ORG_ID` and `VANTAGE_USAGE_SCHEDULE=on`. The id is the number from `GET https://treg.to/orgs`, not the team's name. An owner's token can read the report; other roles are untested.
4. Optional: set a default daily cap per customer in treg, as a second limit behind our own:

   ```sh
   curl -X PUT "https://treg.to/orgs/$TREG_ORG_ID/budgets/customer" \
     -H "X-Treg-Token: $TREG_ADMIN_TOKEN" -H "content-type: application/json" \
     -d '{"daily_cap_micro": 250000}'
   ```

   This also caps `internal`. treg calls its caps advisory, so ours stays the exact one.
5. To charge: create the meter and price in the Polar sandbox, then set `POLAR_USAGE_BILLING_ENABLED=true`, `POLAR_ACCESS_TOKEN` and `POLAR_USAGE_BILLING_START` in Neon. The start is a date such as `2027-04-01`: nothing from before it is ever charged, and without it billing stays off. It stays on the sandbox unless `POLAR_SERVER=production`.

Customers see their month at `/workspace/usage`, at provider cost. If you add a markup, change that page first, because it would show them your cost.
