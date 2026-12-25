import express from 'express';
import request from 'supertest';

import {
  MAX_EXPRESSION_CHARS,
  MAX_REQUEST_WHERE_CHARS,
  MAX_WHERE_CHARS,
} from '@/dfe/textLimits';
import chartsRouter from '@/routers/external-api/v2/charts';

const app = express();
app.use(express.json());
app.use(chartsRouter);

const send = (series: Record<string, unknown>[]) =>
  request(app)
    .post('/series')
    .send({
      startTime: 1735689600000,
      endTime: 1735693200000,
      series: series.map(one => ({
        sourceId: '507f1f77bcf86cd799439011',
        aggFn: 'count',
        where: '',
        groupBy: [],
        ...one,
      })),
    });
const text = (length: number) => 'x'.repeat(length);

// A request that passes validation goes on to ask for a team, which is a 403.
describe('the text of an external chart request', () => {
  it.each([
    ['a where at its limit', [{ where: text(MAX_WHERE_CHARS) }]],
    ['a field at its limit', [{ field: text(MAX_EXPRESSION_CHARS) }]],
    [
      'series at the limit together',
      Array(4).fill({ where: text(MAX_REQUEST_WHERE_CHARS / 4) }),
    ],
  ])('takes %s', async (_, series) => {
    expect((await send(series)).status).toBe(403);
  });

  it.each([
    ['a where past its limit', [{ where: text(MAX_WHERE_CHARS + 1) }]],
    ['a field past its limit', [{ field: text(MAX_EXPRESSION_CHARS + 1) }]],
    ['a groupBy past it', [{ groupBy: [text(MAX_EXPRESSION_CHARS + 1)] }]],
    [
      'series past the limit together',
      Array(5).fill({ where: text(MAX_REQUEST_WHERE_CHARS / 5 + 1) }),
    ],
  ])('rejects %s', async (_, series) => {
    const res = await send(series);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/at most|is over/);
  });
});
