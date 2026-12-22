/** Writes numbers of any width one after another, without gaps. */
export class BitWriter {
  private readonly bytes: number[] = [];
  private used = 8;

  write(value: number, width: number): void {
    for (let bit = width - 1; bit >= 0; bit--) {
      if (this.used === 8) {
        this.bytes.push(0);
        this.used = 0;
      }
      this.bytes[this.bytes.length - 1]! |= ((value >>> bit) & 1) << (7 - this.used++);
    }
  }

  /**
   * Writes a whole number from 0 up in as few bits as its size needs
   * (Exp-Golomb code). `order` is the usual width of the numbers.
   */
  writeNumber(value: number, order: number): void {
    const shifted = value + 2 ** order;
    const width = 32 - Math.clz32(shifted);
    this.write(0, width - order - 1);
    this.write(shifted, width);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

/** Reads what BitWriter wrote. Throws a RangeError past the end. */
export class BitReader {
  private readonly bytes: Uint8Array;
  private at = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  /** Bits not read yet. */
  get left(): number {
    return 8 * this.bytes.length - this.at;
  }

  read(width: number): number {
    if (width > this.left) throw new RangeError('The data ends too early.');
    let value = 0;
    for (let n = 0; n < width; n++, this.at++) {
      value = value * 2 + ((this.bytes[this.at >> 3]! >> (7 - (this.at & 7))) & 1);
    }
    return value;
  }

  readNumber(order: number): number {
    let zeros = 0;
    while (this.read(1) === 0) {
      if (++zeros + order > 30) throw new RangeError('A number is too large.');
    }
    const width = zeros + order;
    return 2 ** width + this.read(width) - 2 ** order;
  }
}

/** Folds signed numbers into 0, 1, 2, … so that small ones stay small. */
export function fold(value: number): number {
  return value < 0 ? -2 * value - 1 : 2 * value;
}

export function unfold(value: number): number {
  return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
}
