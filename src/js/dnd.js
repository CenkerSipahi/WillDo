/*
 * WillDo — Drag-and-Drop & WCAG Keyboard Reordering Module
 * Uses custom MIME type application/x-willdo-task-id so internal drags never collide
 * with accidental file drops.
 */

export const DND_MIME = 'application/x-willdo-task-id';

let activeDraggedTaskId = null;

function clearDropIndicators() {
  for (const el of document.querySelectorAll('.drop-before, .drop-after, .drop-target')) {
    el.classList.remove('drop-before', 'drop-after', 'drop-target');
  }
}

export function attachTaskDragHandlers(rowEl, task, { canReorder, onReorder, onMoveKey }) {
  rowEl.setAttribute('draggable', 'true');

  rowEl.addEventListener('dragstart', (e) => {
    activeDraggedTaskId = task.id;
    rowEl.classList.add('is-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DND_MIME, task.id);
      e.dataTransfer.setData('text/plain', task.title);
    }
  });

  rowEl.addEventListener('dragend', () => {
    activeDraggedTaskId = null;
    rowEl.classList.remove('is-dragging');
    clearDropIndicators();
  });

  rowEl.addEventListener('dragover', (e) => {
    if (!canReorder()) return;
    const draggingId = activeDraggedTaskId || e.dataTransfer?.getData(DND_MIME);
    if (!draggingId || draggingId === task.id) return;
    if (e.dataTransfer?.types && !Array.from(e.dataTransfer.types).includes(DND_MIME)) return;

    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

    const rect = rowEl.getBoundingClientRect();
    const isAfter = e.clientY > rect.top + rect.height / 2;
    rowEl.classList.toggle('drop-after', isAfter);
    rowEl.classList.toggle('drop-before', !isAfter);
  });

  rowEl.addEventListener('dragleave', () => {
    rowEl.classList.remove('drop-before', 'drop-after');
  });

  rowEl.addEventListener('drop', (e) => {
    if (!canReorder()) return;
    const draggingId = e.dataTransfer?.getData(DND_MIME) || activeDraggedTaskId;
    if (!draggingId || draggingId === task.id) return;

    e.preventDefault();
    e.stopPropagation();
    const rect = rowEl.getBoundingClientRect();
    const position = e.clientY > rect.top + rect.height / 2 ? 'after' : 'before';
    clearDropIndicators();
    onReorder(draggingId, task.id, position);
  });

  // WCAG keyboard alternative: Alt+ArrowUp / Alt+ArrowDown
  rowEl.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (!canReorder()) return;
    e.preventDefault();
    e.stopPropagation();
    onMoveKey(task.id, e.key === 'ArrowUp' ? -1 : 1);
  });
}

export function attachSidebarDropTarget(btnEl, listId, onMoveToList) {
  btnEl.addEventListener('dragover', (e) => {
    const hasMime = e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(DND_MIME);
    if (!hasMime && !activeDraggedTaskId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    btnEl.classList.add('drop-target');
  });

  btnEl.addEventListener('dragleave', () => {
    btnEl.classList.remove('drop-target');
  });

  btnEl.addEventListener('drop', (e) => {
    const draggingId = e.dataTransfer?.getData(DND_MIME) || activeDraggedTaskId;
    btnEl.classList.remove('drop-target');
    if (!draggingId) return;
    e.preventDefault();
    e.stopPropagation();
    clearDropIndicators();
    onMoveToList(draggingId, listId);
  });
}

/**
 * Re-indexes order values of a task array subset cleanly with step 10 (0, 10, 20...).
 */
export function reorderTasksInList(orderedTasks, draggedId, targetId, position) {
  const fromIdx = orderedTasks.findIndex((t) => t.id === draggedId);
  const toIdx = orderedTasks.findIndex((t) => t.id === targetId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return false;

  const moved = orderedTasks.splice(fromIdx, 1)[0];
  let insertIdx = orderedTasks.findIndex((t) => t.id === targetId);
  if (insertIdx === -1) return false;
  if (position === 'after') insertIdx += 1;
  orderedTasks.splice(insertIdx, 0, moved);

  orderedTasks.forEach((t, idx) => {
    t.order = idx * 10;
  });
  return true;
}

export function moveTaskByOffset(orderedTasks, taskId, delta) {
  const idx = orderedTasks.findIndex((t) => t.id === taskId);
  if (idx === -1) return { moved: false, newIndex: idx };
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= orderedTasks.length) return { moved: false, newIndex: idx };

  const [item] = orderedTasks.splice(idx, 1);
  orderedTasks.splice(nextIdx, 0, item);
  orderedTasks.forEach((t, i) => {
    t.order = i * 10;
  });
  return { moved: true, newIndex: nextIdx, total: orderedTasks.length };
}
