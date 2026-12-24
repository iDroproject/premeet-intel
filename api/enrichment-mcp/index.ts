// PreMeet — MCP Enrichment Function
// POST /api/enrichment-mcp
//
// Connects to BrightData MCP endpoint to fetch Crunchbase + ZoomInfo
// company data in parallel. Returns unified CompanyIntel JSON.
//
// Request body:
//   { "companyName": string, "companyDomain?": string }
//
// Feature flag: MCP_ENRICHMENT (env). When "false", returns 503.

// Node.js runtime: MCP is reached over SSE, which does not work on the edge
// runtime, and needs a longer budget than the 25s edge limit.
export const config = { runtime: 'nodejs', maxDuration: 60 };

import { corsHeadersFor, corsResponse } from '../_shared/cors.js';
import { requireAuth } from '../_shared/auth-middleware.js';
import { sql } from '../_shared/db.js';
import { aggregateCompanyIntel } from './aggregator.js';
import { reserveCredits, rolloverIfNeeded } from '../_shared/credits.js';
import type { EnrichmentMcpRequest } from './types.js';

function jsonResponse(body: unknown, cors: Record<string, string>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

async function handler(req: Request): Promise<Response> {
  const cors = corsHeadersFor(req);

  if (req.method === 'OPTIONS') return corsResponse(req);

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, cors, 405);
  }

  // Feature flag check
  const mcpEnabled = process.env.MCP_ENRICHMENT;
  if (mcpEnabled === 'false') {
    return jsonResponse({ error: 'MCP enrichment is disabled' }, cors, 503);
  }

  // Step 1: Authenticate
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;
  const { userId } = auth.context;

  // Step 2: Parse and validate request
  let body: EnrichmentMcpRequest;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, cors, 400);
  }

  if (!body.companyName || typeof body.companyName !== 'string') {
    return jsonResponse({ error: 'Missing required field: companyName' }, cors, 400);
  }

  if (body.companyName.length > 200) {
    return jsonResponse({ error: 'companyName exceeds maximum length (200)' }, cors, 400);
  }

  if (body.companyDomain && (typeof body.companyDomain !== 'string' || body.companyDomain.length > 253)) {
    return jsonResponse({ error: 'Invalid companyDomain' }, cors, 400);
  }

  // Step 3: Check credits. Roll the month over BEFORE reading the counters, so last
  // month's usage can't block the first request of a new month.
  await rolloverIfNeeded(userId);
  const userRows = await sql`
    SELECT credits_used, credits_limit, credits_reset_month, subscription_tier
    FROM users WHERE id = ${userId} LIMIT 1
  `;

  if (userRows.length === 0) {
    return jsonResponse({ error: 'User not found' }, cors, 404);
  }

  const user = userRows[0];
  if (user.credits_used >= user.credits_limit) {
    return jsonResponse({
      error: 'Credit limit reached',
      creditsUsed: user.credits_used,
      creditsLimit: user.credits_limit,
      tier: user.subscription_tier,
    }, cors, 402);
  }

  // Step 4: Check MCP API key
  const mcpApiKey = process.env.MCP_API_KEY;
  if (!mcpApiKey) {
    return jsonResponse({ error: 'MCP enrichment service not configured' }, cors, 503);
  }

  // Step 5: Aggregate Crunchbase + ZoomInfo in parallel
  try {
    const { intel, sources, anyCached } = await aggregateCompanyIntel(
      body.companyName,
      body.companyDomain,
      userId,
      mcpApiKey,
    );

    // At least one source must succeed
    if (!sources.crunchbase.success && !sources.zoominfo.success) {
      return jsonResponse({
        error: 'Both enrichment sources failed',
        sources,
      }, cors, 502);
    }

    // Charge only when a source produced a FRESH SUCCESS (not merely non-cached
    // because it failed). Reserve atomically to enforce the tier cap uniformly.
    const anyFreshFetch =
      (sources.crunchbase.success && !sources.crunchbase.cached) ||
      (sources.zoominfo.success && !sources.zoominfo.cached);

    if (anyFreshFetch) {
      const reserved = await reserveCredits(userId, 1);
      if (reserved === null) {
        return jsonResponse({ error: 'Credit limit reached', creditsLimit: user.credits_limit }, cors, 402);
      }
    }

    return jsonResponse({
      data: intel,
      sources,
      cached: !anyFreshFetch,
      fetchedAt: new Date().toISOString(),
    }, cors);
  } catch (err) {
    console.error('[enrichment-mcp] Unexpected error:', (err as Error).message);
    return jsonResponse({ error: 'Internal server error' }, cors, 500);
  }
}

// On the Node.js runtime a bare default-exported function is called with the
// legacy (req, res) pair, not a web Request. Exporting an object with `fetch`
// is what opts in to the web-standard signature this handler is written for.
export default { fetch: handler };
