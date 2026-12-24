// DFE: size testing-library's async budget for a contended CI runner.
//
// `waitFor` and every `findBy*` default to 1000ms, which is the assertion
// budget, not the test budget. Under the 4 workers CI runs on, Mantine popover
// and react-hook-form validation transitions land outside it - ColorSwatchInput
// "closes the popover after a selection" is the one that surfaces first.
//
// Kept BELOW jest.dfe.config.js's testTimeout on purpose: whichever budget is
// smaller decides the error message, and "unable to find element X" names the
// problem where "exceeded timeout" does not.

import { beforeEach, expect, jest } from '@jest/globals';
import { configure } from '@testing-library/dom';

configure({ asyncUtilTimeout: 5000 });

// DFE hides blank values in the JSON viewer by default, where upstream's
// DBRowJsonViewer.test.tsx starts from shown and toggles hiding on. Pin
// upstream's start for that one file so its suite runs unchanged.
if (
  expect.getState().testPath?.endsWith('/components/DBRowJsonViewer.test.tsx')
) {
  beforeEach(() => {
    window.localStorage.setItem(
      'hdx_json_viewer_options',
      JSON.stringify({
        normallyExpanded: true,
        whiteSpace: 'pre-wrap',
        tabulate: true,
        filterBlanks: false,
      }),
    );
  });
}

// DFE offers no alert in the chart editor, where upstream's editor suite adds
// and removes one. Turn the feature on for that one file.
if (
  expect
    .getState()
    .testPath?.endsWith('/__tests__/DBEditTimeChartForm.test.tsx')
) {
  jest.mock('@/dfe/embedFeatures', () => ({
    ...jest.requireActual('@/dfe/embedFeatures'),
    isEmbedFeatureEnabled: () => true,
  }));
}
