import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildSerpRequestBody, classifyProxyRequest } from '../../api/_shared/brightdata-allowlist';

const { proxyFetch } = vi.hoisted(() => ({ proxyFetch: vi.fn() }));
vi.mock('../../src/background/waterfall-data-fetch/brightdata-proxy', () => ({ proxyFetch }));

import { serpFindLinkedInUrl } from '../../src/background/waterfall-data-fetch/serp-api';

const google = 'https://www.google.com/search?q=x';

describe('proxy rules for the synchronous SERP call', () => {
  it('allows Google searches and counts them as billable', () => {
    expect(classifyProxyRequest('POST', '/request', { url: google })).toMatchObject({ ok: true, billable: true });
  });

  it.each(['https://example.com/search?q=x', 'http://www.google.com/search?q=x', 'https://www.google.com/maps', '', undefined])(
    'rejects %s',
    (url) => {
      expect(classifyProxyRequest('POST', '/request', { url }).ok).toBe(false);
    },
  );

  it('pins the zone and format', () => {
    expect(buildSerpRequestBody(google)).toEqual({
      zone: 'serp', url: google, format: 'json', data_format: 'parsed_light',
    });
  });
});

describe('serpFindLinkedInUrl', () => {
  beforeEach(() => proxyFetch.mockReset());

  it('reads the profile URL from the inline results with one request', async () => {
    const body = JSON.stringify({ organic: [{ link: 'https://www.linkedin.com/in/jane-doe?trk=x' }] });
    proxyFetch.mockResolvedValue(new Response(JSON.stringify({ status_code: 200, body })));

    expect(await serpFindLinkedInUrl('Jane Doe')).toBe('https://www.linkedin.com/in/jane-doe');
    expect(proxyFetch).toHaveBeenCalledTimes(1);
    expect(proxyFetch.mock.calls[0].slice(0, 2)).toEqual(['/request', 'POST']);
  });

  it('returns null when nothing matches', async () => {
    proxyFetch.mockResolvedValue(new Response(JSON.stringify({ status_code: 200, body: '{"organic":[]}' })));
    expect(await serpFindLinkedInUrl('Nobody')).toBeNull();
  });

  it('throws on an upstream error so the waterfall can fall back', async () => {
    proxyFetch.mockResolvedValue(new Response('no funds', { status: 402 }));
    await expect(serpFindLinkedInUrl('Jane Doe')).rejects.toThrow('HTTP 402');
  });
});
