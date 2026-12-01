import { describe, expect, it } from 'vitest';
import { insightTable, parseReviewArgs, topicTable } from '../src/cli/review.js';

describe('review CLI argument parsing', () => {
  it('defaults to listing pending insights', () => {
    expect(parseReviewArgs([])).toMatchObject({ command: 'list', limit: 50, json: false });
  });

  it('parses filters and ids', () => {
    expect(parseReviewArgs(['list', '--status', 'confirmed', '--topic', 'topic_1', '--limit', '10'])).toMatchObject({
      command: 'list',
      status: 'confirmed',
      topicId: 'topic_1',
      limit: 10,
    });
    expect(parseReviewArgs(['confirm', 'ins_1'])).toMatchObject({ command: 'confirm', id: 'ins_1' });
    expect(parseReviewArgs(['report', 'rep_1', '--out', '/tmp/report.md'])).toMatchObject({
      command: 'report',
      id: 'rep_1',
      out: '/tmp/report.md',
    });
  });

  it('rejects invalid filters and missing ids', () => {
    expect(() => parseReviewArgs(['list', '--status', 'bogus'])).toThrow(/--status/);
    expect(() => parseReviewArgs(['--limit', '0'])).toThrow(/--limit/);
    expect(() => parseReviewArgs(['confirm'])).toThrow(/requires/);
    expect(() => parseReviewArgs(['--unknown'])).toThrow(/unknown option/);
  });

  it('renders operator tables without leaking the raw JSON', () => {
    expect(insightTable([])).toBe('no insights waiting for review.');
    const text = insightTable([
      { id: 'ins_1', topicId: 'topic_1', category: 'need', title: 'A very long insight title', status: 'pending_review', summary: '' },
    ]);
    expect(text).toContain('ID');
    expect(text).toContain('pending_review');
    expect(topicTable([{ id: 'topic_1', title: 'Demand', status: 'done', keywords: ['ai', 'crm'] }])).toContain('Demand');
  });
});
