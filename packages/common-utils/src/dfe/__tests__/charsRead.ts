/**
 * How many characters `read` looks at one by one or searches through, up to
 * `limit`. Past that it throws, so work that grows with the square of a text
 * still ends. An error from `read` itself is one of its answers.
 */
export function charsRead(read: () => unknown, limit: number): number {
  const { charAt, indexOf } = String.prototype;
  let chars = 0;
  const add = (more: number) => {
    chars += more;
    if (chars > limit) throw new Error('past the limit');
  };
  String.prototype.charAt = function (at) {
    add(1);
    return charAt.call(this, at);
  };
  String.prototype.indexOf = function (text, from = 0) {
    const found = indexOf.call(this, text, from);
    add(Math.max(0, (found < 0 ? this.length : found) - from));
    return found;
  };
  try {
    read();
  } catch {
    // Counted all the same.
  } finally {
    Object.assign(String.prototype, { charAt, indexOf });
  }
  return chars;
}
