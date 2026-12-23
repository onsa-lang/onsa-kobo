// The plainest editor, a textarea. It stands in for the real one until KT-4.
import type { Project } from '../project/project.ts';
import type { Editor } from './editor.ts';
import { h } from './dom.ts';

export function plainEditor(project: Project): Editor {
  let path = '';
  const area = h('textarea', { class: 'plain-editor', spellcheck: 'false', autocapitalize: 'off', wrap: 'off', 'aria-label': 'コード' });
  const load = () => { area.value = project.file(path)?.text ?? ''; };
  area.addEventListener('input', () => project.edit(path, area.value, area));
  const stop = project.listen((e) => {
    if (e.type !== 'text' || e.path !== path || e.by === area) return;
    const { selectionStart, selectionEnd } = area;
    load();
    area.setSelectionRange(selectionStart, selectionEnd);
  });
  return {
    element: area,
    open(next) {
      path = next;
      load();
    },
    mark() {},
    reveal(from, to) {
      area.focus();
      area.setSelectionRange(from, to);
      const line = area.value.slice(0, from).split('\n').length - 1;
      const height = parseFloat(getComputedStyle(area).lineHeight) || 20;
      area.scrollTop = Math.max(0, line * height - area.clientHeight / 2);
    },
    close: stop,
  };
}
