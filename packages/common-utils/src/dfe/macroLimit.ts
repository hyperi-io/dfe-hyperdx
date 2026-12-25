/** DFE: how many macros one template may hold, and how deep in each other. */
import { scanTemplateTokens } from '@/variables';

const MAX_MACROS = 500;
const MAX_DEPTH = 5;

const MACRO = /\$__\w/g;

export class TooManyMacrosError extends Error {
  constructor() {
    super(
      `This has too many macros to expand. The most is ${MAX_MACROS}, and ${MAX_DEPTH} inside each other.`,
    );
    this.name = 'TooManyMacrosError';
  }
}

// `scanTemplateTokens` calls the check below, which reads a template with it.
let reading = false;

/**
 * Whether `template` is past a limit. It is read as the expansion reads it, so
 * the depth found here is the depth that would be expanded.
 */
export function dfeHasTooManyMacros(
  template: string,
  macroNames: readonly string[],
  skipSqlComments?: boolean,
): boolean {
  if (reading) return false;
  const count = template.match(MACRO)?.length ?? 0;
  if (count <= MAX_DEPTH || count > MAX_MACROS) return count > MAX_MACROS;

  reading = true;
  try {
    let level = [template];
    for (let depth = 0; level.length > 0; depth++) {
      const macros = level
        .flatMap(text =>
          scanTemplateTokens(text, macroNames, {
            onMalformed: 'skip',
            skipSqlComments,
          }),
        )
        .flatMap(token => (token.kind === 'macro' ? token : []));
      if (depth === MAX_DEPTH) return macros.length > 0;
      level = macros.flatMap(({ args }) =>
        args.filter(arg => arg.includes('$__')),
      );
    }
    return false;
  } finally {
    reading = false;
  }
}
