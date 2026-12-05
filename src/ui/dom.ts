// ============================================================
// 极简 DOM 构建工具与表单控件 (无框架)。
// ============================================================

export type Child = Node | string | number | boolean | null | undefined | false;

export interface HProps {
  class?: string;
  className?: string;
  id?: string;
  style?: Partial<CSSStyleDeclaration> | string;
  text?: string;
  html?: string;
  attrs?: Record<string, string | number | boolean | undefined | null>;
  on?: Record<string, EventListenerOrEventListenerObject>;
  value?: string | number;
  checked?: boolean;
  disabled?: boolean;
  type?: string;
  title?: string;
  dataset?: Record<string, string>;
  [key: string]: unknown;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: HProps | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null) continue;
      if (key === 'class' || key === 'className') el.className = String(val);
      else if (key === 'id') el.id = String(val);
      else if (key === 'style') {
        if (typeof val === 'string') el.getAttribute('style') ?? (el.style.cssText = val);
        else Object.assign(el.style, val as Partial<CSSStyleDeclaration>);
      } else if (key === 'text') el.textContent = String(val);
      else if (key === 'html') el.innerHTML = String(val);
      else if (key === 'attrs') {
        for (const [ak, av] of Object.entries(val as Record<string, unknown>)) {
          if (av !== undefined && av !== null) el.setAttribute(ak, String(av));
        }
      } else if (key === 'on') {
        for (const [ev, fn] of Object.entries(val as Record<string, EventListener>)) {
          el.addEventListener(ev, fn);
        }
      } else if (key === 'dataset') {
        Object.assign(el.dataset, val);
      } else if (key === 'value') {
        (el as HTMLInputElement).value = String(val);
      } else if (key === 'checked') {
        (el as HTMLInputElement).checked = Boolean(val);
      } else if (key === 'selected') {
        (el as HTMLOptionElement).selected = Boolean(val);
      } else if (key === 'disabled') {
        (el as HTMLButtonElement).disabled = Boolean(val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), val as EventListener);
      } else {
        el.setAttribute(key, String(val));
      }
    }
  }
  for (const c of children.flat(Infinity) as Child[]) {
    if (c === null || c === undefined || c === false || c === true || c === '') continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

// ------------------------------------------------------------
// 控件
// ------------------------------------------------------------

export interface SliderOpts {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
  accent?: string;
}

export function sliderRow(o: SliderOpts): HTMLElement {
  const fmt = o.format ?? ((v: number) => String(v));
  const valEl = h('span', { class: 'ctrl-value' }, fmt(o.value) + (o.unit ? ` ${o.unit}` : ''));
  const input = h('input', {
    type: 'range', min: o.min, max: o.max, step: o.step, value: o.value,
    disabled: o.disabled,
    on: {
      input: () => {
        const v = Number((input as HTMLInputElement).value);
        valEl.textContent = fmt(v) + (o.unit ? ` ${o.unit}` : '');
        o.onChange(v);
      },
    },
  }) as HTMLInputElement;
  if (o.accent) (input as HTMLElement).style.setProperty('--accent', o.accent);
  return h('label', { class: 'ctrl-row' },
    h('div', { class: 'ctrl-head' }, h('span', { class: 'ctrl-label' }, o.label), valEl),
    input,
  );
}

export interface SelectOpts {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
}

export function selectRow(o: SelectOpts): HTMLElement {
  const sel = h('select', {
    class: 'ctrl-select',
    on: { change: () => o.onChange((sel as HTMLSelectElement).value) },
  }, ...o.options.map((op) => h('option', { value: op.value, selected: op.value === o.value }, op.label))) as HTMLSelectElement;
  sel.value = o.value;
  return h('label', { class: 'ctrl-row' },
    h('div', { class: 'ctrl-head' }, h('span', { class: 'ctrl-label' }, o.label)),
    sel,
  );
}

export function toggleRow(label: string, checked: boolean, onChange: (v: boolean) => void, hint?: string): HTMLElement {
  const cb = h('input', {
    type: 'checkbox', checked,
    on: { change: () => onChange((cb as HTMLInputElement).checked) },
  }) as HTMLInputElement;
  return h('label', { class: 'ctrl-toggle' },
    h('span', { class: 'switch' }, cb, h('span', { class: 'switch-track' })),
    h('span', { class: 'ctrl-toggle-text' }, label, hint ? h('small', {}, hint) : null),
  );
}

export function segmented<T extends string>(
  options: Array<{ value: T; label: string; icon?: string }>,
  value: T,
  onChange: (v: T) => void,
): HTMLElement {
  const btns = options.map((o) =>
    h('button', {
      type: 'button',
      class: 'seg-btn' + (o.value === value ? ' active' : ''),
    }, o.icon ? h('span', { class: 'seg-icon' }, o.icon) : null, o.label),
  );
  const root = h('div', { class: 'segmented', role: 'tablist' }, ...btns);
  btns.forEach((b, i) => {
    b.addEventListener('click', () => {
      btns.forEach((x, j) => x.classList.toggle('active', j === i));
      onChange(options[i].value);
    });
  });
  return root;
}

export function card(title: string | null, ...children: Child[]): HTMLElement {
  return h('section', { class: 'card' },
    title ? h('header', { class: 'card-head' }, h('h3', {}, title)) : null,
    h('div', { class: 'card-body' }, ...children),
  );
}

export function statCard(label: string, value: string, sub?: string, tone?: 'default' | 'red' | 'orange' | 'green' | 'cyan'): HTMLElement {
  return h('div', { class: `stat-card${tone ? ' tone-' + tone : ''}` },
    h('div', { class: 'stat-value' }, value),
    h('div', { class: 'stat-label' }, label),
    sub ? h('div', { class: 'stat-sub' }, sub) : null,
  );
}

export function badge(text: string, tone: 'cyan' | 'red' | 'orange' | 'green' | 'gray' | 'purple' = 'gray'): HTMLElement {
  return h('span', { class: `badge badge-${tone}` }, text);
}

// ------------------------------------------------------------
// Toast / Modal
// ------------------------------------------------------------

let toastRoot: HTMLElement | null = null;
export function toast(message: string, kind: 'info' | 'ok' | 'err' = 'info', ms = 2600): void {
  if (!toastRoot) {
    toastRoot = h('div', { class: 'toast-root' });
    document.body.appendChild(toastRoot);
  }
  const t = h('div', { class: `toast toast-${kind}` }, message);
  toastRoot.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

export interface ModalHandle { close: () => void; }

export function modal(opts: {
  title: string;
  body: HTMLElement | string;
  actions?: Array<{ label: string; kind?: 'primary' | 'ghost' | 'danger'; onClick?: (m: ModalHandle) => void }>;
  width?: number;
}): ModalHandle {
  const overlay = h('div', { class: 'modal-overlay' });
  const close = () => overlay.remove();
  const box = h('div', { class: 'modal-box', style: { width: (opts.width ?? 480) + 'px' } },
    h('div', { class: 'modal-head' }, h('h3', {}, opts.title), h('button', { class: 'modal-x', onClick: close }, '×')),
    h('div', { class: 'modal-body' }, typeof opts.body === 'string' ? h('div', { html: opts.body }) : opts.body),
    h('div', { class: 'modal-actions' },
      ...(opts.actions ?? [{ label: '关闭', onClick: (m) => m.close() }]).map((a) =>
        h('button', {
          class: `btn btn-${a.kind ?? 'ghost'}`,
          onClick: () => a.onClick?.({ close }),
        }, a.label)),
    ),
  );
  overlay.appendChild(box);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  return { close };
}

/** 确认对话框 (Promise<boolean>) */
export function confirmDialog(message: string, title = '请确认', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal({
      title,
      body: h('p', { style: { margin: '4px 0', lineHeight: '1.7' } }, message),
      actions: [
        { label: '取消', onClick: (h2) => { h2.close(); resolve(false); } },
        { label: '确认', kind: danger ? 'danger' : 'primary', onClick: (h2) => { h2.close(); resolve(true); } },
      ],
    });
    void m;
  });
}
