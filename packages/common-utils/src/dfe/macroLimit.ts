/** DFE: limits on the work of reading one template and expanding its macros. */
import { isBrowser } from '@/core/utils';
import { RenderLimitError } from '@/dfe/renderLimit';
import { MalformedMacroArgsError } from '@/macroErrors';
import { findBalancedParens, scanTemplateTokens } from '@/variables';

/** ClickHouse's default `max_query_size`. A browser has no limit. */
export const MAX_TEMPLATE_CHARS = 256 * 1024;
const MAX_MACROS = 500;
const MAX_DEPTH = 5;

const MACRO = /\$__\w/g;
const MACRO_WITH_ARGS = /\$__(\w+)\(/g;

const isTooLong = (template: string) =>
  !isBrowser && template.length > MAX_TEMPLATE_CHARS;

export class TooManyMacrosError extends RenderLimitError {
  constructor(template = '') {
    super(
      isTooLong(template)
        ? `This is too long to read. It may have ${MAX_TEMPLATE_CHARS.toLocaleString('en')} characters at most.`
        : `This has too many macros to expand. The most is ${MAX_MACROS}, and ${MAX_DEPTH} inside each other.`,
    );
    this.name = 'TooManyMacrosError';
  }
}

type ScanOptions = NonNullable<Parameters<typeof scanTemplateTokens>[2]>;

/**
 * Whether finding the end of each macro reads the template more often than
 * macros inside each other can. One left open is read to the end of the text.
 */
function readsTooMuch(
  template: string,
  macroNames: readonly string[],
  onMalformed: ScanOptions['onMalformed'],
): boolean {
  let left = MAX_DEPTH * template.length;
  for (const { 0: macro, 1: name, index } of template.matchAll(
    MACRO_WITH_ARGS,
  )) {
    if (!macroNames.includes(name)) continue;
    const start = index + macro.length - 1;
    const end = findBalancedParens(template, start);
    // The caller stops here too.
    if (end < 0 && onMalformed !== 'skip') return false;
    left -= (end < 0 ? template.length : end) - start;
    if (left < 0) return true;
  }
  return false;
}

/** Whether macros are inside each other past the limit, read as the caller does. */
function isTooDeep(
  template: string,
  macroNames: readonly string[],
  options: ScanOptions,
): boolean {
  let level = [template];
  for (let depth = 0; level.length > 0; depth++) {
    const macros = level
      .flatMap(text => scanTemplateTokens(text, macroNames, options))
      .flatMap(token => (token.kind === 'macro' ? token : []));
    if (depth === MAX_DEPTH) return macros.length > 0;
    level = macros.flatMap(({ args }) =>
      args.filter(arg => arg.includes('$__')),
    );
  }
  return false;
}

// `scanTemplateTokens` calls the check below, which reads a template with it.
let reading = false;

/** Whether `template` is past a limit, for a caller that scans it with `options`. */
export function dfeHasTooManyMacros(
  template: string,
  macroNames: readonly string[],
  options: ScanOptions = {},
): boolean {
  if (reading) return false;
  if (isTooLong(template)) return true;
  const count = template.match(MACRO)?.length ?? 0;
  if (count <= MAX_DEPTH || count > MAX_MACROS) return count > MAX_MACROS;

  reading = true;
  try {
    return (
      readsTooMuch(template, macroNames, options.onMalformed) ||
      isTooDeep(template, macroNames, options)
    );
  } catch (error) {
    // The caller reports this itself.
    if (error instanceof MalformedMacroArgsError) return false;
    throw error;
  } finally {
    reading = false;
  }
}

const NOT_IN_A_NAME = /[^\w:]/g;

/**
 * The end of a `${name}` whose name begins at `start`, or -1. Nothing past the
 * name is read, so a brace left open costs no more than the text after it.
 */
export function dfeBraceEnd(input: string, start: number): number {
  NOT_IN_A_NAME.lastIndex = start;
  const end = NOT_IN_A_NAME.exec(input)?.index ?? -1;
  return input.charAt(end) === '}' ? end : -1;
}
