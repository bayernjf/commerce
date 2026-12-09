import type { ContentPerformanceRecord } from './content-performance.js';
import type { ContentCostTotal } from './content-costs.js';

/** Structural ports, so either the read model or the service can be injected. */
export interface PerformanceSource {
  latestByContent(): Promise<ContentPerformanceRecord[]>;
}

export interface CostSource {
  byContent(): Promise<ContentCostTotal[]>;
}

/**
 * Cost vs. return per published content (G7). This is the module that makes
 * the other three readable as one story:
 *
 *   brand assets  → what the brand sounds like
 *   content plan  → when each piece was meant to go out
 *   performance   → what it brought back
 *   cost          → what it took to make
 *
 * Nothing is stored here; every figure is derived from the two read models,
 * so ROI can never drift from its inputs.
 */
export interface ContentRoiRow {
  contentId: string;
  productId: string;
  channel: string;
  currency: string;
  impressions: number;
  clicks: number;
  conversions: number;
  gmv: number;
  adSpend: number;
  /** Production cost folded from `content.cost.recorded`. */
  productionCost: number;
  /** gmv - adSpend - productionCost. */
  netContribution: number;
  /** netContribution / productionCost. Null when there is no cost to divide by. */
  roi: number | null;
  /** True when performance and cost were recorded in different currencies. */
  currencyMismatch: boolean;
}

export interface ChannelRoiSummary {
  channel: string;
  contentCount: number;
  gmv: number;
  adSpend: number;
  productionCost: number;
  netContribution: number;
  roi: number | null;
}

export class ContentRoiReadModel {
  constructor(
    private readonly performance: PerformanceSource,
    private readonly costs: CostSource,
  ) {}

  async rows(): Promise<ContentRoiRow[]> {
    const perf = await this.performance.latestByContent();
    const costTotals = await this.costs.byContent();
    const costByContent = new Map(costTotals.map((t) => [t.contentId, t]));

    const rows: ContentRoiRow[] = perf.map((p) => {
      const cost = costByContent.get(p.contentId);
      const productionCost = cost?.costAmount ?? 0;
      const currencyMismatch = cost !== undefined && cost.currency !== p.currency;
      const netContribution = p.gmv - p.adSpend - productionCost;
      return {
        contentId: p.contentId,
        productId: p.productId,
        channel: p.channel,
        currency: p.currency,
        impressions: p.impressions,
        clicks: p.clicks,
        conversions: p.conversions,
        gmv: round2(p.gmv),
        adSpend: round2(p.adSpend),
        productionCost: round2(productionCost),
        netContribution: round2(netContribution),
        // A cross-currency ratio would be a made-up number, so report null.
        roi: currencyMismatch || productionCost === 0 ? null : round4(netContribution / productionCost),
        currencyMismatch,
      };
    });

    // Cost recorded for content that has no measurement yet still belongs in
    // the report: it is spend with an unknown return, not spend that never
    // happened. ROI stays null for those rows.
    for (const t of costTotals) {
      if (rows.some((r) => r.contentId === t.contentId)) continue;
      rows.push({
        contentId: t.contentId,
        productId: t.productId,
        channel: t.channel,
        currency: t.currency,
        impressions: 0,
        clicks: 0,
        conversions: 0,
        gmv: 0,
        adSpend: 0,
        productionCost: t.costAmount,
        netContribution: round2(-t.costAmount),
        roi: null,
        currencyMismatch: false,
      });
    }

    return rows.sort((a, b) => a.contentId.localeCompare(b.contentId));
  }

  /**
   * Per-channel rollup. `roi` is null when any row in the channel mixes
   * currencies, because a blended number would be meaningless.
   */
  async summarizeByChannel(): Promise<ChannelRoiSummary[]> {
    const byChannel = new Map<string, ChannelRoiSummary & { mixed: boolean }>();
    for (const row of await this.rows()) {
      const acc =
        byChannel.get(row.channel) ??
        {
          channel: row.channel,
          contentCount: 0,
          gmv: 0,
          adSpend: 0,
          productionCost: 0,
          netContribution: 0,
          roi: null,
          mixed: false,
        };
      acc.contentCount += 1;
      acc.gmv += row.gmv;
      acc.adSpend += row.adSpend;
      acc.productionCost += row.productionCost;
      acc.netContribution += row.netContribution;
      acc.mixed = acc.mixed || row.currencyMismatch;
      byChannel.set(row.channel, acc);
    }
    return Array.from(byChannel.values())
      .map((acc) => ({
        channel: acc.channel,
        contentCount: acc.contentCount,
        gmv: round2(acc.gmv),
        adSpend: round2(acc.adSpend),
        productionCost: round2(acc.productionCost),
        netContribution: round2(acc.netContribution),
        roi: acc.mixed || acc.productionCost === 0 ? null : round4(acc.netContribution / acc.productionCost),
      }))
      .sort((a, b) => a.channel.localeCompare(b.channel));
  }
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;
