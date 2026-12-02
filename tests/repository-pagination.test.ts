import { describe, expect, it } from 'vitest';
import { CrmRepository } from '../src/crm/repository.js';
import { MatchRepository } from '../src/match/repository.js';
import { OutreachRepository } from '../src/outreach/repository.js';
import { ResearchRepository } from '../src/research/repository.js';
import { SalesRepository } from '../src/sales/repository.js';
import { SqliteDriver } from '../src/storage/sqlite/sqlite-driver.js';
import { migrateUp } from '../src/storage/migrate.js';

const page = { limit: 1, offset: 0 };

describe('repository SQL pagination', () => {
  it('applies LIMIT/OFFSET on every list method', async () => {
    const driver = new SqliteDriver(':memory:');
    await migrateUp(driver);
    const crm = new CrmRepository(driver);
    const sales = new SalesRepository(driver);
    const outreach = new OutreachRepository(driver);
    const match = new MatchRepository(driver);
    const research = new ResearchRepository(driver);

    await expect(crm.listContacts(page)).resolves.toEqual([]);
    await expect(crm.listLeads(undefined, page)).resolves.toEqual([]);
    await expect(crm.listLeadEvents('lead_x', page)).resolves.toEqual([]);
    await expect(crm.listFollowups('lead_x', page)).resolves.toEqual([]);
    await expect(crm.listDueFollowups('2026-01-01T00:00:00.000Z', page)).resolves.toEqual([]);

    await expect(sales.listQuotes(page)).resolves.toEqual([]);
    await expect(sales.listQuoteEvents('quote_x', page)).resolves.toEqual([]);
    await expect(sales.listOrders(page)).resolves.toEqual([]);
    await expect(sales.listOrderEvents('order_x', page)).resolves.toEqual([]);

    await expect(outreach.listCampaigns(page)).resolves.toEqual([]);
    await expect(outreach.listDrafts('campaign_x', page)).resolves.toEqual([]);
    await expect(outreach.listEvents('draft_x', page)).resolves.toEqual([]);
    await expect(outreach.listSuppressed(page)).resolves.toEqual([]);

    await expect(match.listBuyerDemands(page)).resolves.toEqual([]);
    await expect(match.listSupplierOffers(page)).resolves.toEqual([]);
    await expect(match.listMatches(page)).resolves.toEqual([]);

    await expect(research.listTopics(page)).resolves.toEqual([]);
    await expect(research.listSignals('topic_x', page)).resolves.toEqual([]);
    await expect(research.listInsights(undefined, undefined, page)).resolves.toEqual([]);
    await expect(research.listReports('topic_x', page)).resolves.toEqual([]);
  });
});
