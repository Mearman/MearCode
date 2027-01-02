import type { Active, SensorProps } from "@dnd-kit/core";
import { getOwnerDocument } from "@dnd-kit/utilities";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Options {
  /**
   * Starts the drag of an item, for its `dragstart`. Calls `onEnd` when the drag is over, also when its
   * element is gone by then, and says whether the item was let go where the items sort.
   */
  readonly startDrag: (
    event: DragEvent,
    activeId: Active["id"],
    onEnd: (isInList: boolean) => void,
  ) => void;
  /** Whether a point is where the items sort. Elsewhere something else takes what is dragged. */
  readonly isInList: (point: Point) => boolean;
  readonly onFinish: () => void;
}

/**
 * Sorts items while the browser drags one, which goes on over the other windows of the app, where a
 * pointer's own events end. The element needs the `draggable` attribute.
 */
export class NativeDragSensor {
  static activators = [{ eventName: "onDragStart" as const, handler: () => true }];
  autoScrollEnabled = true;
  private readonly document: Document;

  constructor(private readonly props: Omit<SensorProps<Options>, "activeNode" | "context">) {
    const event = props.event as DragEvent;
    this.document = getOwnerDocument(event.target);
    this.document.addEventListener("dragover", this.move, true);
    props.onStart({ x: event.clientX, y: event.clientY });
    props.options.startDrag(event, props.active, this.end);
  }

  private move = ({ clientX: x, clientY: y }: DragEvent) => {
    if (this.props.options.isInList({ x, y })) this.props.onMove({ x, y });
  };

  private end = (isInList: boolean) => {
    this.document.removeEventListener("dragover", this.move, true);
    this.props.options.onFinish();
    if (isInList) this.props.onEnd();
    else this.props.onCancel();
  };
}
