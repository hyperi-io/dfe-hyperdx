/**
 * DFE: ask the engine whether the search on screen would make a valid rule.
 *
 * Plain state rather than react-query: DBSearchPage renders the component that
 * calls this, and upstream's tests render that page behind a PARTIAL
 * `@tanstack/react-query` mock.
 */
import { useEffect, useState } from 'react';
import { ChartConfig } from '@hyperdx/common-utils/dist/types';

import {
  errorResponse,
  hasNoFilter,
  NO_FILTER_REFUSAL,
  parseRefusal,
  parseWarnings,
  RuleCheck,
} from '@/dfe/ruleCheck';
import { exportSql, validateRule } from '@/dfe/ruleRequests';

// chartConfig already follows the search bar behind a debounce, so this only
// absorbs the source picker settling.
const CHECK_DELAY_MS = 300;

// An engine that predates the validate route answers 404 or 405. The check then
// never runs again for the session and Create stays on. The check calls only the
// route that writes nothing, so an older engine is never asked to create a rule.
let engineValidates = true;

async function check(
  chartConfig: ChartConfig,
  savedSearchName: string | null | undefined,
): Promise<RuleCheck> {
  if (!engineValidates) {
    return { state: 'unavailable' };
  }
  try {
    const { rawSql } = await exportSql(chartConfig);
    const body = await validateRule(rawSql, savedSearchName);
    return { state: 'valid', warnings: parseWarnings(body) };
  } catch (err) {
    const response = errorResponse(err);
    if (response?.status === 404 || response?.status === 405) {
      engineValidates = false;
    } else if (response?.status === 422) {
      try {
        const refusal = parseRefusal(await response.clone().json());
        if (refusal) {
          return { state: 'refused', refusal };
        }
      } catch {
        // A body that is not JSON is not a refusal the engine made.
      }
    }
    return { state: 'unavailable' };
  }
}

export function useRuleCheck(
  chartConfig: ChartConfig | null,
  savedSearchName: string | null | undefined,
  enabled: boolean,
): RuleCheck {
  const [result, setResult] = useState<RuleCheck>({ state: 'idle' });
  // The export ignores the time range, so a new range is not a new question.
  const key = chartConfig
    ? JSON.stringify({ ...chartConfig, dateRange: undefined })
    : '';

  useEffect(() => {
    if (!chartConfig || !enabled) {
      setResult({ state: 'idle' });
      return;
    }
    // The ordinary state of the page when it opens, so the engine is not asked.
    if (hasNoFilter(chartConfig)) {
      setResult({ state: 'refused', refusal: NO_FILTER_REFUSAL });
      return;
    }
    let live = true;
    setResult({ state: 'checking' });
    const timer = setTimeout(async () => {
      const answer = await check(chartConfig, savedSearchName);
      if (live) {
        setResult(answer);
      }
    }, CHECK_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // chartConfig is read through `key`, which changes when its content does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, savedSearchName, enabled]);

  return result;
}

/** Test seam: forget that an engine had no validate route. */
export function resetRuleCheck(): void {
  engineValidates = true;
}
