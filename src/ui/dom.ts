// 极简 DOM 构建与通用控件（无框架）

export type Child = Node | string | number | false | null | undefined;

export type HProps = Record<string, unknown> & {
  class?: string;
  dataset?: Record<string, string>;
  on?: Record<string, EventListener>;
  html?: string;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: HProps,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'dataset') Object.assign(el.dataset, v as Record<string, string>);
      else if (k === 'on') {
        for (const [ev, fn] of Object.entries(v as Record<string, EventListener>)) el.addEventListener(ev, fn);
      } else if (k.startsWith('aria-') || k.startsWith('data-')) el.setAttribute(k, String(v));
      else {
        try { (el as unknown as Record<string, unknown>)[k] = v; } catch { el.setAttribute(k, String(v)); }
      }
    }
  }
  for (const c of children.flat()) {
    if (c === false || c === null || c === undefined) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

export function clear(el: HTMLElement): void { el.innerHTML = ''; }

export function toast(message: string, kind: 'info' | 'ok' | 'err' = 'info', ms = 3200): void {
  const wrap = document.getElementById('toast-wrap');
  if (!wrap) return;
  const t = h('div', { class: `toast toast-${kind}` }, message);
  wrap.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 350);
  }, ms);
}

export interface ModalHandle { close: () => void; body: HTMLElement }

export function modal(title: string, content: Node | HTMLElement, opts: { wide?: boolean } = {}): ModalHandle {
  const overlay = h('div', { class: 'modal-overlay' });
  const box = h('div', { class: `modal-box${opts.wide ? ' modal-wide' : ''}` });
  const head = h('div', { class: 'modal-head' }, h('h3', {}, title));
  const closeBtn = h('button', { class: 'icon-btn', 'aria-label': '关闭', onclick: () => handle.close() }, '✕');
  head.appendChild(closeBtn);
  const body = h('div', { class: 'modal-body' });
  if (content instanceof Node) body.appendChild(content);
  else body.appendChild(content);
  box.append(head, body);
  overlay.appendChild(box);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) handle.close(); });
  document.body.appendChild(overlay);
  const handle: ModalHandle = {
    body,
    close: () => { overlay.classList.remove('show'); setTimeout(() => overlay.remove(), 200); },
  };
  requestAnimationFrame(() => overlay.classList.add('show'));
  return handle;
}

/** 滑块行：标签 + 数值 + input */
export function sliderField(opts: {
  label: string; value: number; min: number; max: number; step: number;
  unit?: string; format?: (v: number) => string; onChange: (v: number) => void;
  disabled?: boolean;
}): HTMLElement {
  const val = h('span', { class: 'slider-val' }, opts.format ? opts.format(opts.value) : `${opts.value}${opts.unit ?? ''}`);
  const input = h('input', {
    type: 'range', min: String(opts.min), max: String(opts.max), step: String(opts.step),
    value: String(opts.value), disabled: opts.disabled,
    on: { input: () => {
      const v = parseFloat((input as HTMLInputElement).value);
      val.textContent = opts.format ? opts.format(v) : `${v}${opts.unit ?? ''}`;
      opts.onChange(v);
    } },
  }) as HTMLInputElement;
  return h('label', { class: `field slider-field${opts.disabled ? ' is-disabled' : ''}` },
    h('div', { class: 'field-head' }, h('span', { class: 'field-label' }, opts.label), val),
    input);
}

export function selectField<T extends string>(opts: {
  label: string; value: T; options: { value: T; label: string }[];
  onChange: (v: T) => void;
}): HTMLElement {
  const sel = h('select', { class: 'select', on: { change: () => opts.onChange((sel as HTMLSelectElement).value as T) } }) as HTMLSelectElement;
  for (const o of opts.options) {
    const opt = h('option', { value: o.value }, o.label) as HTMLOptionElement;
    if (o.value === opts.value) opt.selected = true;
    sel.appendChild(opt);
  }
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, opts.label), sel);
}

export function textField(opts: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }): HTMLElement {
  const input = h('input', { class: 'input', type: 'text', value: opts.value, placeholder: opts.placeholder ?? '',
    on: { input: () => opts.onChange((input as HTMLInputElement).value) } }) as HTMLInputElement;
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, opts.label), input);
}

export function button(label: string, onClick: () => void, kind: 'primary' | 'ghost' | 'danger' | 'accent' = 'ghost', disabled = false): HTMLButtonElement {
  return h('button', { class: `btn btn-${kind}`, disabled, onclick: () => { if (!disabled) onClick(); } }, label) as HTMLButtonElement;
}

export function card(title: string | Node, ...children: Child[]): HTMLElement {
  const c = h('section', { class: 'card' });
  if (title) c.appendChild(h('header', { class: 'card-head' }, title instanceof Node ? title : h('h2', {}, title)));
  const body = h('div', { class: 'card-body' });
  for (const ch of children) if (ch !== false && ch != null) body.appendChild(ch instanceof Node ? ch : document.createTextNode(String(ch)));
  c.appendChild(body);
  return c;
}

export function badge(text: string, tone: 'ok' | 'warn' | 'err' | 'info' | 'muted' = 'info'): HTMLElement {
  return h('span', { class: `badge badge-${tone}` }, text);
}

export function stat(label: string, value: string, sub?: string, tone?: string): HTMLElement {
  return h('div', { class: `stat${tone ? ` stat-${tone}` : ''}` },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
    sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

/** 标签页容器；返回 {root, tabs, setActive} */
export function tabs<T extends string>(tabDefs: { id: T; label: string; render: () => HTMLElement }[]): { root: HTMLElement; setActive: (id: T) => void } {
  const nav = h('div', { class: 'tabs-nav' });
  const panels = h('div', { class: 'tabs-panels' });
  const buttons = new Map<T, HTMLButtonElement>();
  const panelMap = new Map<T, HTMLElement>();
  for (const d of tabDefs) {
    const b = h('button', { class: 'tab-btn', onclick: () => setActive(d.id) }, d.label) as HTMLButtonElement;
    buttons.set(d.id, b);
    nav.appendChild(b);
    const p = h('div', { class: 'tab-panel', hidden: true });
    p.appendChild(d.render());
    panelMap.set(d.id, p);
    panels.appendChild(p);
  }
  const root = h('div', { class: 'tabs' }, nav, panels);
  function setActive(id: T): void {
    for (const [tid, b] of buttons) b.classList.toggle('active', tid === id);
    for (const [tid, p] of panelMap) p.hidden = tid !== id;
  }
  setActive(tabDefs[0].id);
  return { root, setActive };
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function formatTime(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}
