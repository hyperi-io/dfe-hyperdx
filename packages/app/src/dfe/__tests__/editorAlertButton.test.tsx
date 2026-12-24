/**
 * The chart editor offers no alert in DFE, where alerting is the engine's. With
 * the feature on, the same editor shows the button.
 */
import React from 'react';
import {
  DisplayType,
  SavedChartConfig,
} from '@hyperdx/common-utils/dist/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen } from '@testing-library/react';

import DBEditTimeChartForm from '@/components/DBEditTimeChartForm';

let mockAlertsFeature = false;

jest.mock('@/dfe/embedFeatures', () => {
  const actual = jest.requireActual('@/dfe/embedFeatures');
  return {
    ...actual,
    isEmbedFeatureEnabled: (id: string) =>
      id === 'alerts' && mockAlertsFeature
        ? true
        : actual.isEmbedFeatureEnabled(id),
  };
});

jest.mock('@/hooks/useFetchMetricResourceAttrs', () => ({
  useFetchMetricResourceAttrs: jest.fn().mockReturnValue({
    data: [],
  }),
  parseAttributeKeysFromSuggestions: jest.fn().mockReturnValue([]),
}));

jest.mock('@/hooks/useFetchMetricMetadata', () => ({
  useFetchMetricMetadata: jest.fn().mockReturnValue({
    data: null,
  }),
}));

jest.mock('@/hooks/useMetadata', () => ({
  useMetadataWithSettings: jest.fn().mockReturnValue({}),
  // The raw SQL editor's completions
  useMultipleAllFields: jest.fn().mockReturnValue({ data: [] }),
  useGetKeyValues: jest.fn().mockReturnValue({
    data: [
      {
        key: 'MetricName',
        value: ['test.metric.gauge', 'test.metric.sum'],
      },
    ],
  }),
  useGetValuesDistribution: jest.fn().mockReturnValue({
    data: undefined,
    isFetching: false,
    error: undefined,
  }),
}));

jest.mock('@/components/SourceSelect', () => ({
  SourceSelectControlled: ({ control, name }: any) => {
    const { useController } = jest.requireActual('react-hook-form');
    const { field } = useController({ control, name });
    return (
      <select
        data-testid="source-selector"
        value={field.value ?? ''}
        onChange={event => field.onChange(event.target.value)}
      >
        <option value="metric-source">Metric Source</option>
        <option value="log-source">Logs</option>
        <option value="other-source">Other Source</option>
        <option value="$metrics">$metrics</option>
      </select>
    );
  },
}));

jest.mock('@/components/ChartSQLPreview', () => ({
  __esModule: true,
  default: () => <div>Chart SQL Preview</div>,
}));

jest.mock('@/components/DBNumberChart', () => ({
  __esModule: true,
  default: () => <div>Number Chart</div>,
}));

jest.mock('@/components/SearchInput/SearchInputV2', () => ({
  __esModule: true,
  default: () => <div>Search Input</div>,
}));

jest.mock('@/components/DBSqlRowTableWithSidebar', () => ({
  __esModule: true,
  default: () => <div>SQL Row Table</div>,
}));

jest.mock('@/components/MaterializedViews/MVOptimizationIndicator', () => ({
  __esModule: true,
  default: () => <div>MV Indicator</div>,
}));

jest.mock('@/components/SQLEditor/SQLInlineEditor', () => ({
  SQLInlineEditorControlled: () => <div>SQL Editor</div>,
}));

jest.mock('@/source', () => ({
  useSource: jest.fn().mockReturnValue({ data: undefined }),
  getFirstTimestampValueExpression: jest.fn().mockReturnValue('Timestamp'),
  getFirstSeriesNumberFormat: jest.fn().mockReturnValue(undefined),
  useSources: jest.fn().mockReturnValue({ data: [] }),
}));

const chartConfig: SavedChartConfig = {
  name: 'Test Chart',
  source: 'log-source',
  displayType: DisplayType.Number,
  select: [{ aggFn: 'count', aggCondition: '', valueExpression: '' }],
  where: '',
  granularity: 'auto',
};

const editDashboardTile = () =>
  renderWithMantine(
    <QueryClientProvider client={new QueryClient()}>
      <DBEditTimeChartForm
        chartConfig={chartConfig}
        dashboardId="test-dashboard-id"
        dateRange={[new Date('2024-01-01'), new Date('2024-01-02')]}
      />
    </QueryClientProvider>,
  );

describe('the alert button on a dashboard tile', () => {
  it('is absent in DFE', () => {
    mockAlertsFeature = false;
    editDashboardTile();

    expect(screen.getByTestId('chart-run-query-button')).toBeInTheDocument();
    expect(screen.queryByTestId('alert-button')).not.toBeInTheDocument();
  });

  it('is offered with the alerts feature on', () => {
    mockAlertsFeature = true;
    editDashboardTile();

    expect(screen.getByTestId('alert-button')).toHaveTextContent('Add alert');
  });
});
