/** DFE: how many macros one template may hold, and how deep in each other. */
const MAX_MACROS = 500;
const MAX_DEPTH = 5;

const MACRO_OR_BRACKET = /\$__\w+\(?|[()]/g;

export class TooManyMacrosError extends Error {
  constructor() {
    super(
      `This has too many macros to expand. The most is ${MAX_MACROS}, and ${MAX_DEPTH} inside each other.`,
    );
    this.name = 'TooManyMacrosError';
  }
}

export function dfeHasTooManyMacros(template: string): boolean {
  if (!template.includes('$__')) return false;
  let macros = 0;
  let depth = 0;
  // For each open bracket, whether it belongs to a macro.
  const open: boolean[] = [];
  for (const [part] of template.matchAll(MACRO_OR_BRACKET)) {
    if (part === ')') {
      if (open.pop()) depth--;
      continue;
    }
    const isMacro = part !== '(';
    if (isMacro) macros++;
    if (part.endsWith('(')) {
      open.push(isMacro);
      if (isMacro) depth++;
    }
    if (macros > MAX_MACROS || depth > MAX_DEPTH) return true;
  }
  return false;
}
