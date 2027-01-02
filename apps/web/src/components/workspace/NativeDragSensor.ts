import type { Active, SensorProps } from "@dnd-kit/core";
import { getOwnerDocument } from "@dnd-kit/utilities";
import type { DragEvent as ReactDragEvent } from "react";

interface Options {
  /** Hears the `dragstart` of an item, to say what is dragged. */
  readonly onNativeStart: (event: DragEvent, active: Active) => void;
  /** Whether a point is where the items sort. Elsewhere something else takes what is dragged. */
  readonly isAtList: (point: { readonly x: number; readonly y: number }) => boolean;
  readonly onFinish: () => void;
}

/**
 * Sorts items while the browser drags one, which goes on over the other windows of the app, where a
 * pointer's own events end. The element needs the `draggable` attribute.
 */
export class NativeDragSensor {
  static activators = [
    {
      eventName: "onDragStart" as const,
      handler: (
        { nativeEvent }: ReactDragEvent,
        { onNativeStart }: Options,
        { active }: { readonly active: { readonly id: Active["id"] } },
      ) => {
        onNativeStart(nativeEvent, active as Active);
        return true;
      },
    },
  ];
  autoScrollEnabled = true;
  private readonly document: Document;
  private isOver = true;

  constructor(private readonly props: Omit<SensorProps<Options>, "activeNode" | "context">) {
    const event = props.event as DragEvent;
    this.document = getOwnerDocument(event.target);
    this.document.addEventListener("dragover", this.move, true);
    this.document.addEventListener("dragend", this.end, true);
    props.onStart({ x: event.clientX, y: event.clientY });
  }

  private move = ({ clientX: x, clientY: y }: DragEvent) => {
    this.isOver = this.props.options.isAtList({ x, y });
    if (this.isOver) this.props.onMove({ x, y });
  };

  private end = ({ dataTransfer }: DragEvent) => {
    this.document.removeEventListener("dragover", this.move, true);
    this.document.removeEventListener("dragend", this.end, true);
    this.props.options.onFinish();
    // "none" when the user gave up the drag.
    if (this.isOver && dataTransfer?.dropEffect !== "none") this.props.onEnd();
    else this.props.onCancel();
  };
}
