/** DFE: text that reports each read a generated parser makes of it. */
export class CountedText extends String {
  constructor(
    text: string,
    private readonly onRead: (index: number) => void,
  ) {
    super(text);
  }

  charAt(index: number): string {
    this.onRead(index);
    return super.charAt(index);
  }

  charCodeAt(index: number): number {
    this.onRead(index);
    return super.charCodeAt(index);
  }

  substr(from: number, length?: number): string {
    this.onRead(from);
    return super.substr(from, length);
  }
}
