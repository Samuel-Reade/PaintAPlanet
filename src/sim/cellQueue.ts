/** Min-heap of cells ordered by height; equal heights leave in insertion order. */
export class CellQueue {
  private readonly heights: Float64Array;
  private readonly order: Int32Array;
  private readonly cells: Int32Array;
  private size = 0;
  private inserted = 0;

  constructor(capacity: number) {
    this.heights = new Float64Array(capacity);
    this.order = new Int32Array(capacity);
    this.cells = new Int32Array(capacity);
  }

  get length(): number {
    return this.size;
  }

  push(cell: number, height: number): void {
    const order = this.inserted++;
    let slot = this.size++;
    while (slot > 0) {
      const parent = (slot - 1) >> 1;
      const above = this.heights[parent]!;
      if (above < height || (above === height && this.order[parent]! < order)) break;
      this.copy(parent, slot);
      slot = parent;
    }
    this.place(slot, cell, height, order);
  }

  /** Removes and returns the lowest cell. Call only when length > 0. */
  pop(): number {
    const result = this.cells[0]!;
    const last = --this.size;
    if (last > 0) {
      const height = this.heights[last]!, order = this.order[last]!, cell = this.cells[last]!;
      let slot = 0;
      for (;;) {
        let child = 2 * slot + 1;
        if (child >= last) break;
        if (child + 1 < last && this.before(child + 1, child)) child++;
        const below = this.heights[child]!;
        if (height < below || (height === below && order < this.order[child]!)) break;
        this.copy(child, slot);
        slot = child;
      }
      this.place(slot, cell, height, order);
    }
    return result;
  }

  private before(a: number, b: number): boolean {
    const ha = this.heights[a]!, hb = this.heights[b]!;
    return ha < hb || (ha === hb && this.order[a]! < this.order[b]!);
  }

  private copy(from: number, to: number): void {
    this.place(to, this.cells[from]!, this.heights[from]!, this.order[from]!);
  }

  private place(slot: number, cell: number, height: number, order: number): void {
    this.cells[slot] = cell;
    this.heights[slot] = height;
    this.order[slot] = order;
  }
}
