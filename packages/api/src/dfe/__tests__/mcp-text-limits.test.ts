import { z } from 'zod/v3';

import { createTestClient } from '@/mcp/__tests__/mcpTestUtils';

const SEARCH = 8 * 1024;
const EXPRESSION = 10_000;
const CAPPED = [
  'where',
  'condition',
  'left',
  'right',
  'valueExpression',
  'groupBy',
  'columns',
  'pickFilter',
  'values',
];

type Schema = {
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  maxLength?: number;
};
const schemaSchema: z.ZodType<Schema> = z.lazy(() =>
  z.object({
    properties: z.record(schemaSchema).optional(),
    items: schemaSchema.optional(),
    anyOf: z.array(schemaSchema).optional(),
    maxLength: z.number().optional(),
  }),
);

/** The length limit of each search and expression in a schema, by its path. */
const limits = (schema: Schema, path = ''): [string, number | undefined][] => [
  ...Object.entries(schema.properties ?? {}).flatMap(
    ([name, property]): [string, number | undefined][] =>
      CAPPED.includes(name)
        ? [[`${path}${name}`, (property.items ?? property).maxLength]]
        : limits(property, `${path}${name}.`),
  ),
  ...[...(schema.items ? [schema.items] : []), ...(schema.anyOf ?? [])].flatMap(
    inner => limits(inner, path),
  ),
];

describe('the length an MCP tool takes, as the matching API route does', () => {
  const chart = {
    where: SEARCH,
    'select.where': SEARCH,
    'select.valueExpression': EXPRESSION,
    groupBy: EXPRESSION,
  };
  it.each([
    ['clickstack_search', { where: SEARCH, columns: EXPRESSION }],
    ['clickstack_trace_waterfall', { pickFilter: SEARCH }],
    ['clickstack_query_tile', { 'variableValues.values': EXPRESSION }],
    ['clickstack_query_tiles', { 'variableValues.values': EXPRESSION }],
    ['clickstack_table', chart],
    ['clickstack_timeseries', chart],
    ['clickstack_event_patterns', { where: SEARCH }],
    ['clickstack_emerging_signals', { where: SEARCH }],
    [
      'clickstack_event_deltas',
      { 'target.where': SEARCH, 'baseline.where': SEARCH },
    ],
    ['clickstack_service_health', { where: SEARCH }],
    [
      'clickstack_save_saved_search',
      {
        where: SEARCH,
        'filters.condition': SEARCH,
        'filters.left': SEARCH,
        'filters.right': SEARCH,
      },
    ],
  ])('%s', async (name, expected) => {
    const client = await createTestClient({ teamId: 't', userId: 'u' });
    const { tools } = await client.listTools();
    const tool = tools.find(t => t.name === name);
    const found = limits(schemaSchema.parse(tool?.inputSchema));
    expect(Object.fromEntries(found)).toEqual(expected);
  });
});
