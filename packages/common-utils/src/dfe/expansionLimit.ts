/** DFE: how much text macros and variables may write into a query. */
import { RenderLimitError } from '@/dfe/renderLimit';
import type { TemplateExpander } from '@/variables';

/** Four times ClickHouse's default `max_query_size`. */
export const MAX_EXPANDED_CHARS = 1024 * 1024;

/** The most times a macro writes one of its arguments out. */
const MAX_COPIES = 2;

export class ExpansionTooLargeError extends RenderLimitError {
  constructor() {
    super(
      `This query is too large once its macros and variables are expanded. They may write ${MAX_EXPANDED_CHARS.toLocaleString('en')} characters at most.`,
    );
    this.name = 'ExpansionTooLargeError';
  }
}

/** What has been written so far, for all the templates that share a limit. */
class Budget {
  private written = 0;

  check(chars: number): void {
    if (this.written + chars > MAX_EXPANDED_CHARS)
      throw new ExpansionTooLargeError();
  }

  spend(chars: number): void {
    this.check(chars);
    this.written += chars;
  }
}

let shared: Budget | undefined;

/** Holds every template that `expand` expands to one limit between them. */
export function dfeExpandTogether<T>(expand: () => T): T {
  if (shared) return expand();
  shared = new Budget();
  try {
    return expand();
  } finally {
    shared = undefined;
  }
}

/** `expand`, which reads each text once however many series of a chart share it. */
export function dfeOncePerText<Language extends string>(
  expand: (text: string, language: Language) => string,
): (text: string, language: Language) => string {
  const expanded = new Map<string, string>();
  return (text, language) => {
    const key = `${language} ${text}`;
    const known = expanded.get(key);
    if (known !== undefined) return known;
    const answer = expand(text, language);
    expanded.set(key, answer);
    return answer;
  };
}

/** Counts a field written before each of its values, ahead of writing it. */
export function dfeCheckFieldValues(field: string, values: string[]): void {
  const written = values.reduce(
    (chars, value) => chars + field.length + ':"" OR '.length + value.length,
    0,
  );
  (shared ?? new Budget()).spend(written);
}

const limited = new WeakSet<TemplateExpander>();

/**
 * `expander`, which throws once all it has written is past the limit. An
 * argument is counted before the macro around it is written, so each level is
 * held to the limit before there is text for the next.
 */
export function dfeLimitExpansion(
  expander: TemplateExpander,
): TemplateExpander {
  if (limited.has(expander)) return expander;
  const budget = shared ?? new Budget();
  const write = (text: string) => {
    budget.spend(text.length);
    return text;
  };
  const within: TemplateExpander = {
    ...expander,
    expandMacro: token => {
      const chars = token.args.reduce((sum, arg) => sum + arg.length, 0);
      budget.check(MAX_COPIES * chars);
      return write(expander.expandMacro(token));
    },
    expandReference: token => write(expander.expandReference(token)),
  };
  limited.add(within);
  return within;
}
