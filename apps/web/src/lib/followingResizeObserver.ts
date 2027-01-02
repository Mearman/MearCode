// A `ResizeObserver` reports when the window that made it draws. What moves to another window of the app
// is then reported only when the one it came from happens to draw, and never once that one is closed. In
// the desktop app every window's `ResizeObserver` is this one, which has the window of each element
// observe it, also for the libraries that make their own.

const natives = new WeakMap<Window, typeof ResizeObserver>();
const observersOf = new WeakMap<Element, Set<FollowingResizeObserver>>();

const nativeOf = (view: Window): typeof ResizeObserver => natives.get(view) ?? natives.get(window)!;

class FollowingResizeObserver implements ResizeObserver {
  private readonly observers = new Map<Window, ResizeObserver>();
  private readonly targets = new Map<
    Element,
    { readonly observer: ResizeObserver; readonly options: ResizeObserverOptions | undefined }
  >();

  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(target: Element, options?: ResizeObserverOptions): void {
    let observers = observersOf.get(target);
    if (observers === undefined) observersOf.set(target, (observers = new Set()));
    observers.add(this);
    this.observeIn(target, options);
  }

  private observeIn(target: Element, options: ResizeObserverOptions | undefined): void {
    this.targets.get(target)?.observer.unobserve(target);
    const view = target.ownerDocument.defaultView ?? window;
    let observer = this.observers.get(view);
    if (observer === undefined) {
      observer = new (nativeOf(view))((entries) => this.callback(entries, this));
      this.observers.set(view, observer);
    }
    this.targets.set(target, { observer, options });
    observer.observe(target, options);
  }

  unobserve(target: Element): void {
    this.targets.get(target)?.observer.unobserve(target);
    this.targets.delete(target);
    observersOf.get(target)?.delete(this);
  }

  disconnect(): void {
    for (const target of this.targets.keys()) this.unobserve(target);
    this.observers.clear();
  }

  /** Has the window that an element is in now observe it. */
  follow(target: Element): void {
    const known = this.targets.get(target);
    if (known !== undefined) this.observeIn(target, known.options);
  }
}

/** Makes the `ResizeObserver` of a window one that follows its elements to other windows. */
export function installFollowingResizeObserver(view: Window & typeof globalThis): void {
  if (natives.has(view)) return;
  natives.set(view, view.ResizeObserver);
  view.ResizeObserver = FollowingResizeObserver;
}

/** Tells the observers of elements that those changed window. */
export function followResizeObservers(elements: Iterable<Element>): void {
  for (const element of elements) {
    for (const observer of observersOf.get(element) ?? []) observer.follow(element);
  }
}
