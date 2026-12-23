jest.mock('@/api', () => ({ hdxServer: jest.fn() }));
jest.mock('@/config', () => ({ DFE_UI_BASE_URL: 'http://dfe-ui.test' }));

import {
  isChartConfigStale,
  offsetBelowSearchControls,
} from '@/dfe/components/CreateRuleFromSearch';

const config = (source: string) => ({ source });

describe('isChartConfigStale', () => {
  it.each([
    ['source on screen matches the config', config('a'), 'a', false],
    ['picker moved on, config still on the old source', config('a'), 'b', true],
    ['no config yet', null, 'a', true],
    ['no source on screen', config('a'), undefined, false],
  ])('%s', (_name, chartConfig, sourceId, expected) => {
    expect(isChartConfigStale(chartConfig, sourceId)).toBe(expected);
  });
});

describe('offsetBelowSearchControls', () => {
  const at = (element: Element, bottom: number) =>
    jest
      .spyOn(element, 'getBoundingClientRect')
      .mockReturnValue({ ...element.getBoundingClientRect(), bottom });

  it.each([
    ['controls on one row below the button', 100, 140, 48],
    ['controls wrapped over several rows', 100, 260, 168],
    ['the button on the last row', 200, 200, 8],
  ])('clears %s', (_name, buttonBottom, controlsBottom, expected) => {
    const controls = document.createElement('form');
    controls.dataset.testid = 'search-form';
    const button = controls.appendChild(document.createElement('button'));
    at(controls, controlsBottom);
    at(button, buttonBottom);
    expect(offsetBelowSearchControls(button)).toBe(expected);
  });

  it('keeps the default outside the search controls', () => {
    expect(offsetBelowSearchControls(document.createElement('button'))).toBe(
      48,
    );
  });
});
