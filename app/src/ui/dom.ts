// The little that this page needs to make its elements.

type Child = Node | string | false | undefined;

/** `h('button', { class: 'play', onclick }, '鳴らす')`. A name with `on` is a listener, the rest are attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Record<string, unknown> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  set(element, props);
  put(element, ...children);
  return element;
}

export function svg(tag: string, props: Record<string, unknown> = {}, ...children: Element[]): SVGElement {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  set(element, props);
  element.append(...children);
  return element;
}

/** The mark of a flow, in its own colour: on its window, in the list, and on the boxes that call it (KD-22). */
export const mark = (hue: number | undefined): HTMLElement | false => hue !== undefined && h('i', { class: 'mark', style: `--hue: ${hue}`, 'aria-hidden': 'true' });

/** Replaces the children. */
export function put(element: Element, ...children: Child[]): void {
  element.replaceChildren(...children.filter((c): c is Node | string => c !== undefined && c !== false));
}

export function set(element: Element, props: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value as EventListener);
    else if (value === undefined || value === false) element.removeAttribute(name);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
}

/** Brings it under the eyes, and has it stand out for a moment (style.css). */
export function seek(element: HTMLElement): void {
  element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  element.classList.remove('sought');
  // Read, so that it begins anew.
  void element.offsetWidth;
  element.classList.add('sought');
}
