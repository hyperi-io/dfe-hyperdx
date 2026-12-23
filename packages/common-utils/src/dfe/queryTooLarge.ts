/**
 * DFE: ClickHouse refuses a query longer than `max_query_size` with a syntax
 * error, which reads as a mistake in the search rather than its length.
 */

const TOO_LARGE = 'Max query size exceeded';

/** The message shown for a query error, in words the search can act on. */
export function dfeQueryErrorMessage(message: string): string {
  return message.includes(TOO_LARGE)
    ? `This search is too long for ClickHouse to read. Search for fewer values at once, or raise max_query_size. (${message.slice(0, 200)})`
    : message;
}
