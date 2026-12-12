import { useRef, type ReactNode } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors,
  type DragEndEvent, type Modifier,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { GripVertical } from 'lucide-react';
import { cn } from '@/lib/utils';

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * A vertical list the user can reorder by dragging (mouse/touch anywhere on a row) or from the keyboard
 * (focus the row's grip, Space to lift, arrows to move, Space to drop). Calls `onReorder` with the new id order.
 */
export function SortableList<T extends { id: string }>({ items, onReorder, render, label }: {
  items: T[]; onReorder: (ids: string[]) => void; label: string;
  render: (item: T, handle: ReactNode) => ReactNode;
}) {
  const justDragged = useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    // A drag ends with a click on the link under the pointer; swallow it so dropping doesn't navigate.
    justDragged.current = true;
    window.setTimeout(() => { justDragged.current = false; }, 0);
    if (!e.over || e.active.id === e.over.id) return;
    const ids = items.map((i) => i.id);
    onReorder(arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id))));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}
      accessibility={{ screenReaderInstructions: { draggable: `To reorder ${label}, press Space to lift, use the arrow keys to move, Space to drop or Escape to cancel.` } }}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div onClickCapture={(e) => { if (justDragged.current) { e.preventDefault(); e.stopPropagation(); } }}>
          {items.map((item) => <SortableRow key={item.id} id={item.id} label={label}>{(handle) => render(item, handle)}</SortableRow>)}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({ id, label, children }: { id: string; label: string; children: (handle: ReactNode) => ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const handle = (
    <button
      ref={setActivatorNodeRef}
      {...attributes}
      onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler | undefined}
      aria-label={`Reorder ${label}`}
      className="absolute top-1.5 -left-1.5 z-10 flex h-4 w-3 cursor-grab items-center justify-center rounded-sm text-fg-subtle opacity-0 group-hover/row:opacity-60 hover:opacity-100! focus-visible:opacity-100"
    >
      <GripVertical size={11} />
    </button>
  );
  return (
    <div
      ref={setNodeRef}
      style={{ transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined, transition }}
      onPointerDown={listeners?.onPointerDown as React.PointerEventHandler | undefined}
      className={cn('group/row relative rounded-md', isDragging && 'z-20 cursor-grabbing bg-elevated shadow-pop [&_a]:cursor-grabbing')}
    >
      {children(handle)}
    </div>
  );
}
