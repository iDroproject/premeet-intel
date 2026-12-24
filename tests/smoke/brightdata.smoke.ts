// Live smoke test for the BrightData paths PreMeet depends on.
//
//   BRIGHTDATA_SMOKE=live SMOKE_LINKEDIN_URL=https://www.linkedin.com/in/<you> pnpm test:smoke
//
// THESE CALLS ARE BILLED. Without BRIGHTDATA_SMOKE=live everything is skipped.
//   live  2 SERP requests + at most 3 Search records (a blocked search is retried once; blocked ones are not billed)
//   full  also one Dataset Filter record and one Deep Lookup (slower, dearer)
//
// Reads BRIGHTDATA_API_KEY from the environment or .env. Prints which fields came back, never contact values.

import { describe, it, expect, vi } from 'vitest';
import { searchDataset, SEARCH_DATASETS } from '../../api/_shared/search-dataset';
import { serpDiscoverCompany } from '../../api/_shared/serp-api';
import { queryCompany } from '../../api/_shared/dataset-filter';
import { deepLookup, CONTACT_LOOKUP_SPEC } from '../../api/_shared/deep-lookup';
import { buildSerpRequestBody, classifyProxyRequest } from '../../api/_shared/brightdata-allowlist';
import { serpFindLinkedInUrl } from '../../src/background/waterfall-data-fetch/serp-api';

// Runs the extension's own search code, with the proxy's rules applied in place of the deployed proxy.
vi.mock('../../src/background/waterfall-data-fetch/brightdata-proxy', () => ({
  proxyFetch: (path: string, method: string, body: { url: string }) => {
    const decision = classifyProxyRequest(method, path, body);
    if (!decision.ok) throw new Error(decision.error);
    return fetch(`https://api.brightdata.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSerpRequestBody(body.url)),
    });
  },
}));

const mode = process.env.BRIGHTDATA_SMOKE;
const live = mode === 'live' || mode === 'full';
const full = mode === 'full';

const apiKey = process.env.BRIGHTDATA_API_KEY ?? '';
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

  it('SERP (extension): attendee search finds a LinkedIn profile', async () => {
    const start = performance.now();
    const url = await serpFindLinkedInUrl(companyName);
    console.log(`[smoke] serp-extension: ${Math.round(performance.now() - start)}ms, profile found: ${url !== null}`);
    expect(url).not.toBeNull();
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
