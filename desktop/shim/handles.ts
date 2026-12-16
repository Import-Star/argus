// The window page never gets the caller's objects, only numbers; what it sends back is mapped to the caller's own
// objects again (so `showQuickPick` resolves with the very item that was passed in).
export class HandleTable<T> {
  private next = 1;
  private readonly byValue = new Map<T, number>();
  private readonly byHandle = new Map<number, T>();

  // The same object always gets the same handle.
  handleFor(value: T): number {
    let handle = this.byValue.get(value);
    if (handle === undefined) {
      handle = this.next++;
      this.byValue.set(value, handle);
      this.byHandle.set(handle, value);
    }
    return handle;
  }

  get(handle: number): T | undefined {
    return this.byHandle.get(handle);
  }

  getAll(handles: readonly number[] | undefined): T[] {
    return (handles ?? []).map((handle) => this.byHandle.get(handle)).filter((value): value is T => value !== undefined);
  }

  clear(): void {
    this.byValue.clear();
    this.byHandle.clear();
  }

  get size(): number {
    return this.byHandle.size;
  }
}

// Handles for the tree: elements of the last two full refreshes stay known, so a request that was already on its
// way when the tree refreshed still finds its element.
export class GenerationHandles<T> {
  private next = 1;
  private current = new Map<T, number>();
  private previous = new Map<T, number>();
  private readonly reverse = new Map<number, T>();

  handleFor(value: T): number {
    const known = this.current.get(value) ?? this.previous.get(value);
    if (known !== undefined) {
      this.current.set(value, known);
      return known;
    }
    const handle = this.next++;
    this.current.set(value, handle);
    this.reverse.set(handle, value);
    return handle;
  }

  existingHandle(value: T): number | undefined {
    return this.current.get(value) ?? this.previous.get(value);
  }

  get(handle: number): T | undefined {
    return this.reverse.get(handle);
  }

  // A full refresh: forget what was only in the generation before this one.
  nextGeneration(): void {
    for (const [value, handle] of this.previous) {
      if (!this.current.has(value)) {
        this.reverse.delete(handle);
      }
    }
    this.previous = this.current;
    this.current = new Map();
  }
}
