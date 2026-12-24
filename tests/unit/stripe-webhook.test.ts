import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  events: new Set<string>(),
  userUpdates: [] as unknown[][],
  subscriptionUpdates: [] as unknown[][],
  failNextUserUpdate: false,
}));

vi.mock('../../api/_shared/db', () => ({
  sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (text.includes('INSERT INTO billing_events')) {
      const id = values[0] as string;
      if (db.events.has(id)) return [];
      db.events.add(id);
      return [{ id }];
    }
    if (text.includes('DELETE FROM billing_events')) {
      db.events.delete(values[0] as string);
      return [];
    }
    if (text.includes('UPDATE users')) {
      if (db.failNextUserUpdate) {
        db.failNextUserUpdate = false;
        throw new Error('db blip');
      }
      db.userUpdates.push(values);
    }
    if (text.includes('UPDATE subscriptions')) db.subscriptionUpdates.push(values);
    return [];
  },
}));

let event: unknown;
vi.mock('../../api/_shared/stripe', () => ({
  stripe: { webhooks: { constructEventAsync: async () => event } },
  priceIdToTier: () => 'pro',
  creditsLimitForTier: () => 100,
}));

import handler from '../../api/stripe-webhook';

const post = () =>
  handler(new Request('https://example.test/', {
    method: 'POST',
    headers: { 'stripe-signature': 'sig' },
    body: '{}',
  }));

const item = { price: { id: 'price_pro' }, current_period_start: 1_700_000_000, current_period_end: 1_702_000_000 };

beforeEach(() => {
  db.events.clear();
  db.userUpdates.length = 0;
  db.subscriptionUpdates.length = 0;
  db.failNextUserUpdate = false;
  event = {
    id: 'evt_1',
    type: 'customer.subscription.updated',
    data: {
      object: {
        id: 'sub_1',
        status: 'active',
        cancel_at_period_end: false,
        metadata: { premeet_user_id: 'user-1' },
        items: { data: [item] },
      },
    },
  };
});

describe('stripe-webhook', () => {
  it('lets Stripe retry an event whose processing failed', async () => {
    db.failNextUserUpdate = true;
    expect((await post()).status).toBe(500);
    expect(db.userUpdates).toHaveLength(0);

    expect((await post()).status).toBe(200);
    expect(db.userUpdates).toHaveLength(1);
  });

  it('applies a successfully processed event only once', async () => {
    await post();
    expect(await (await post()).json()).toEqual({ received: true, duplicate: true });
    expect(db.userUpdates).toHaveLength(1);
  });

  it('reads the billing period from the subscription item (Stripe API 2025-03-31+)', async () => {
    expect((await post()).status).toBe(200);
    expect(db.subscriptionUpdates[0]).toContain(new Date(1_700_000_000_000).toISOString());
  });
});
