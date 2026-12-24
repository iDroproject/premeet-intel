// Live smoke test for the BrightData paths PreMeet depends on.
//
//   BRIGHTDATA_SMOKE=live SMOKE_LINKEDIN_URL=https://www.linkedin.com/in/<you> pnpm test:smoke
//
// THESE CALLS ARE BILLED. Without BRIGHTDATA_SMOKE=live everything is skipped.
//   live  2 SERP requests + at most 3 Search records
//   full  also one Dataset Filter record and one Deep Lookup (slower, dearer)
//
// Reads BRIGHTDATA_API_KEY and BRIGHTDATA_SERP_CUSTOMER_ID from the environment
// or .env. Prints which fields came back, never contact values.

import { describe, it, expect } from 'vitest';
import { searchDataset, SEARCH_DATASETS } from '../../api/_shared/search-dataset';
import { serpDiscoverCompany } from '../../api/_shared/serp-api';
import { queryCompany } from '../../api/_shared/dataset-filter';
import { deepLookup, CONTACT_LOOKUP_SPEC } from '../../api/_shared/deep-lookup';
import { classifyProxyRequest } from '../../api/_shared/brightdata-allowlist';

const mode = process.env.BRIGHTDATA_SMOKE;
const live = mode === 'live' || mode === 'full';
const full = mode === 'full';

const apiKey = process.env.BRIGHTDATA_API_KEY ?? '';
const customerId = process.env.BRIGHTDATA_SERP_CUSTOMER_ID ?? '';
const companyName = process.env.SMOKE_COMPANY_NAME ?? 'Bright Data';
const companyId = process.env.SMOKE_COMPANY_ID ?? 'bright-data';
const personUrl = process.env.SMOKE_LINKEDIN_URL ?? '';
const personId = personUrl.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1] ?? '';

/** Names of the fields that hold a value. */
function filled(record: Record<string, unknown>): string[] {
  return Object.keys(record).filter((k) => {
    const v = record[k];
    return v != null && v !== '' && !(Array.isArray(v) && v.length === 0);
  });
}

function report(label: string, latencyMs: number, record: Record<string, unknown> | undefined): void {
  console.log(`[smoke] ${label}: ${latencyMs}ms, fields: ${record ? filled(record).join(', ') : 'none'}`);
}

describe.skipIf(!live)('BrightData live smoke', () => {
  it('has an API key', () => {
    expect(apiKey, 'BRIGHTDATA_API_KEY is not set').not.toBe('');
  });

  it('SERP (sync): finds a company LinkedIn page', async () => {
    const res = await serpDiscoverCompany(companyName, apiKey);
    console.log(`[smoke] serp-sync: ${res.latencyMs}ms, company id: ${res.companyLinkedinId}`);
    expect(res.error).toBeNull();
    expect(res.companyLinkedinId).toBeTruthy();
  });

  it('SERP (async unblocker): the path the extension uses through the proxy', async () => {
    expect(customerId, 'BRIGHTDATA_SERP_CUSTOMER_ID is not set').not.toBe('');
    const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    const query = `customer=${encodeURIComponent(customerId)}&zone=serp`;
    const body = {
      url: `https://www.google.com/search?q=${encodeURIComponent(`site:linkedin.com/company ${companyName}`)}&hl=en&gl=us&num=5`,
    };
    const sendPath = `/unblocker/req?${query}`;
    expect(classifyProxyRequest('POST', sendPath, body)).toMatchObject({ ok: true });

    const send = await fetch(`https://api.brightdata.com${sendPath}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    const sendText = await send.text();
    expect(send.ok, `send HTTP ${send.status}: ${sendText.slice(0, 200)}`).toBe(true);

    // The extension cannot read x-response-id across origins, so the id must
    // also be in the body.
    const responseId = (JSON.parse(sendText) as { response_id?: string }).response_id;
    expect(responseId, 'no response_id in the body').toBeTruthy();

    const start = performance.now();
    let result: Response | null = null;
    for (let i = 0; i < 15; i++) {
      result = await fetch(
        `https://api.brightdata.com/unblocker/get_result?${query}&response_id=${responseId}`,
        { headers },
      );
      if (result.status !== 202) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    const text = await result!.text();
    console.log(`[smoke] serp-async: HTTP ${result!.status} after ${Math.round(performance.now() - start)}ms`);
    expect(result!.status, text.slice(0, 200)).toBe(200);
    expect(text).toMatch(/linkedin\.com\/company\//i);
  });

  it('Search: company dataset filters on `id`', async () => {
    const res = await searchDataset(
      SEARCH_DATASETS.companyInfo, [{ name: 'id', operator: '=', value: companyId }], apiKey, { size: 1 },
    );
    report('search-company', res.latencyMs, res.records[0]);
    expect(res.error).toBeNull();
    expect(res.records, `no company matched id=${companyId}`).toHaveLength(1);
    expect(filled(res.records[0])).toContain('name');
  });

  it.skipIf(!personId)('Search: people dataset filters on `linkedin_id`', async () => {
    const res = await searchDataset(
      SEARCH_DATASETS.peopleProfiles, [{ name: 'linkedin_id', operator: '=', value: personId }], apiKey, { size: 1 },
    );
    report('search-person', res.latencyMs, res.records[0]);
    expect(res.error).toBeNull();
    expect(res.records, `no person matched linkedin_id=${personId}`).toHaveLength(1);
  });

  it.skipIf(!personId)('Search: contact-enriched dataset filters on `url`', async () => {
    const res = await searchDataset(
      SEARCH_DATASETS.peopleContactEnriched, [{ name: 'url', operator: '=', value: personUrl }], apiKey, { size: 1 },
    );
    report('search-contact', res.latencyMs, res.records[0]);
    // Not every person is in this dataset, so an empty result is only reported.
    // A rejected field name comes back as an HTTP 400, which does fail here.
    expect(res.error).toBeNull();
    if (res.records.length === 0) console.warn('[smoke] search-contact: no record for this URL');
  });

  it.skipIf(!full)('Dataset Filter: enriched company by `id_lc`', async () => {
    const res = await queryCompany(companyId, apiKey, 90_000);
    report('filter-company', res.latencyMs, res.data ?? undefined);
    expect(res.error).toBeNull();
  });

  it.skipIf(!full || !personId)('Deep Lookup: contact fallback', async () => {
    const name = process.env.SMOKE_FULL_NAME ?? '';
    expect(name, 'SMOKE_FULL_NAME is not set').not.toBe('');
    const res = await deepLookup(CONTACT_LOOKUP_SPEC, { linkedin_url: personUrl, full_name: name }, apiKey);
    report('deep-lookup-contact', res.latencyMs, res.data ?? undefined);
    expect(res.error).toBeNull();
  });
});
