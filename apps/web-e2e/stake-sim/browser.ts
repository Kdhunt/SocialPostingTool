/**
 * A person at a browser: loads the hub's real pages in happy-dom, runs their
 * real scripts against the simulated API, and acts only through what the
 * page shows (labels, buttons, links). There is no rendering, so nothing here
 * can judge how a page looks; it can judge what is there and what it does.
 */
import { Browser, type BrowserPage } from 'happy-dom';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { clientCode } from './client-code';
import { computeAccessibleName, getRole, isInaccessible } from './dom';
import { apiUrl, runDir, webUrl } from './env';

export interface Incident {
  who: string;
  where: string;
  kind: 'script-error' | 'http' | 'hydration';
  detail: string;
}

type Name = string | RegExp;

function matches(name: string, wanted: Name): boolean {
  return typeof wanted === 'string' ? name === wanted : wanted.test(name);
}

const tidy = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

export class Person {
  readonly incidents: Incident[] = [];
  /** Every page kind and control used, for the coverage list. */
  static readonly used = new Set<string>();
  static readonly seen = new Map<string, Set<string>>();
  private browser: Browser;
  page: BrowserPage;
  /** Answers given to window.confirm / window.prompt, newest last. */
  confirmAnswer = true;
  promptAnswer: string | null = null;
  dialogs: string[] = [];
  /** The last request the hub turned down, e.g. "403 POST /campaigns". */
  lastRefusal = '';
  /** Where the page last sent the browser outside the hub (Facebook's sign-in). */
  leftFor = '';
  copied = '';
  private running = 0;

  constructor(
    readonly who: string,
    readonly role: string,
    readonly timeZone = 'America/Denver',
  ) {
    this.browser = new Browser({
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
        handleDisabledFileLoadingAsSuccess: true,
        navigator: { userAgent: 'Mozilla/5.0 (StakeSimulation)', maxTouchPoints: 0 },
      },
    } as never);
    this.page = this.browser.newPage();
  }

  get window(): any {
    return this.page.mainFrame.window;
  }
  get document(): any {
    return this.window.document;
  }
  get path(): string {
    const url = new URL(this.page.url || webUrl, webUrl);
    return url.pathname + url.search;
  }
  /** The page kind, e.g. /campaigns/:id. */
  get route(): string {
    return routeOf(this.path);
  }

  async goto(target: string): Promise<void> {
    await this.page.goto(new URL(target, webUrl).toString());
    this.installWindow();
    this.page.evaluate(await clientCode());
    await this.settle();
  }

  private installWindow(): void {
    const w = this.window;
    this.running = 0;
    const send = w.fetch.bind(w);
    w.fetch = async (input: any, init?: any) => {
      this.running += 1;
      // happy-dom hands out the preloaded build manifest a second time after it was read.
      if (String(input?.url ?? input).includes('/_nuxt/builds/')) {
        const manifest = await (await fetch(new URL(String(input?.url ?? input), webUrl))).text();
        this.running -= 1;
        return new w.Response(manifest, { headers: { 'content-type': 'application/json' } });
      }
      // happy-dom reuses any answer that carries an ETag without asking again; real browsers ask.
      const target = String(input?.url ?? input);
      if (target.startsWith(apiUrl))
        (this.browser.defaultContext as any).responseCache.clear({ url: target });
      try {
        const response = await send(input, init);
        if (response.status >= 400) {
          this.lastRefusal = `${response.status} ${init?.method ?? 'GET'} ${new URL(response.url).pathname}`;
          if (response.status >= 500) this.report('http', this.lastRefusal);
        }
        for (const read of ['json', 'text', 'blob', 'arrayBuffer'] as const) {
          const original = response[read].bind(response);
          response[read] = async () => {
            this.running += 1;
            try {
              return await original();
            } finally {
              setTimeout(() => (this.running = Math.max(0, this.running - 1)), 0);
            }
          };
        }
        return response;
      } finally {
        // The page's own handlers for this answer run before it counts as finished.
        setTimeout(() => (this.running = Math.max(0, this.running - 1)), 2);
      }
    };
    w.addEventListener('error', (event: any) =>
      this.report('script-error', String(event.error?.stack ?? event.message)),
    );
    w.addEventListener('unhandledrejection', (event: any) =>
      this.report('script-error', String(event.reason?.stack ?? event.reason)),
    );
    w.confirm = (text: string) => {
      this.dialogs.push(text);
      return this.confirmAnswer;
    };
    w.prompt = (text: string) => {
      this.dialogs.push(text);
      return this.promptAnswer;
    };
    w.location.assign = (target: string) => {
      this.leftFor = target;
    };
    w.navigator.clipboard.writeText = async (text: string) => {
      this.copied = text;
    };
    w.alert = (text: string) => void this.dialogs.push(text);
    // Styles are not loaded; tell the page they were, after it starts listening.
    const append = w.document.head.appendChild.bind(w.document.head);
    w.document.head.appendChild = (el: any) => {
      const added = append(el);
      if (el.tagName === 'LINK') setTimeout(() => el.dispatchEvent(new w.Event('load')), 0);
      return added;
    };
    w.print = () => void this.dialogs.push('[print]');
  }

  /** Waits until no request is running and the page has stopped changing. */
  async settle(): Promise<void> {
    const until = performance.now() + 15_000;
    let quiet = 0;
    let last = '';
    while (performance.now() < until && quiet < 4) {
      await new Promise((resolve) => setTimeout(resolve, 12));
      const now = this.document.body?.innerHTML ?? '';
      quiet = now === last && this.running === 0 && !this.booting() ? quiet + 1 : 0;
      last = now;
    }
    const said = this.page.virtualConsolePrinter.readAsString();
    for (const line of said.split(/\n(?=\S)/)) {
      if (/error|warn|mismatch/i.test(line) && !/AbortError|aborted|Failed to preload/.test(line))
        this.report('script-error', line.slice(0, 600));
    }
    if (quiet < 4) this.report('script-error', 'The page was still busy after 15 seconds.');
    this.takeStock();
  }

  private booting(): boolean {
    const root = this.document.querySelector('#__nuxt');
    // Before a page's own code arrives, the app shows nothing at all.
    return root !== null && (!root.__vue_app__ || tidy(root.textContent) === '');
  }

  report(kind: Incident['kind'], detail: string): void {
    this.incidents.push({ who: this.who, where: this.path, kind, detail });
    appendFileSync(
      path.join(runDir, 'incidents.jsonl'),
      `${JSON.stringify(this.incidents.at(-1))}\n`,
    );
  }

  /** Remembers what this page offers, so the coverage list comes from what people actually see. */
  private takeStock(): void {
    const key = `${this.role} ${this.route}`;
    const seen = Person.seen.get(key) ?? new Set<string>();
    for (const el of this.controls()) seen.add(labelOf(el));
    Person.seen.set(key, seen);
  }

  // --- Reading --------------------------------------------------------------

  text(): string {
    return tidy(this.visibleText(this.document.body));
  }
  main(): string {
    return tidy(
      this.visibleText(this.document.querySelector('.app-shell__main') ?? this.document.body),
    );
  }
  private visibleText(root: any): string {
    let out = '';
    const walk = (node: any): void => {
      if (node.nodeType === 3) out += node.textContent;
      if (node.nodeType !== 1) return;
      if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) || node.hidden) return;
      const block = !['SPAN', 'A', 'STRONG', 'EM', 'B', 'I', 'CODE'].includes(node.tagName);
      if (block) out += ' ';
      if (node.tagName === 'TEXTAREA') out += node.value;
      for (const child of [...node.childNodes]) walk(child);
      if (block) out += ' ';
    };
    if (root) walk(root);
    return out;
  }
  heading(): string {
    return tidy(this.document.querySelector('h1')?.textContent);
  }
  alerts(): string[] {
    return [...this.document.querySelectorAll('[role=alert],[role=status]')]
      .filter((el: any) => !isInaccessible(el))
      .map((el: any) => tidy(el.textContent))
      .filter(Boolean);
  }
  /** Alerts that report something wrong, leaving out information and success notes. */
  problems(): string[] {
    return [
      ...this.document.querySelectorAll('[role=alert]:not(.alert--info):not(.alert--success)'),
    ]
      .map((el: any) => tidy(el.textContent))
      .filter(Boolean);
  }
  items(selector: string): string[] {
    return [...this.document.querySelectorAll(selector)].map((el: any) => tidy(el.textContent));
  }

  // --- Finding --------------------------------------------------------------

  controls(root: any = this.document): any[] {
    return [
      ...root.querySelectorAll(
        'a[href],button,input,select,textarea,summary,[contenteditable=true],[role=tab]',
      ),
    ].filter((el: any) => !isInaccessible(el));
  }

  describe(el: any): string {
    return `${getRole(el)} "${computeAccessibleName(el)}"${el.disabled ? ' (off)' : ''}`;
  }

  find(role: string, name: Name, within?: any): any[] {
    return this.controls(within ?? this.document).filter(
      (el) => getRole(el) === role && matches(computeAccessibleName(el), name),
    );
  }

  private one(role: string, name: Name, within?: any): any {
    const found = this.find(role, name, within);
    if (found.length === 0) {
      const there = this.controls(within ?? this.document)
        .filter((el) => getRole(el) === role)
        .map((el) => computeAccessibleName(el));
      throw new Error(
        `${this.who} at ${this.path}: no ${role} "${String(name)}". There are: ${there.slice(0, 40).join(' | ')}. Alerts: ${this.alerts().join(' / ')}`,
      );
    }
    return found[0];
  }

  /** The names of everything on the page with this role. */
  names(role: string): string[] {
    return this.controls()
      .filter((el) => getRole(el) === role)
      .map((el) => computeAccessibleName(el));
  }

  /** One link of each kind on the page, by name, for trying each kind once. */
  linkKinds(withMenu: boolean): Map<string, string> {
    const kinds = new Map<string, string>();
    const page = withMenu ? null : this.document.querySelector('.app-shell__main');
    for (const el of this.controls(page ?? this.document)) {
      if (
        getRole(el) !== 'link' ||
        /^(https?:|mailto:|otpauth:)/.test(el.getAttribute('href') ?? '')
      )
        continue;
      if (!kinds.has(labelOf(el))) kinds.set(labelOf(el), computeAccessibleName(el));
    }
    return kinds;
  }

  has(role: string, name: Name): boolean {
    return this.find(role, name).length > 0;
  }

  /** The smallest list item, form or section holding this text. */
  row(text: Name, selector = 'li'): any {
    const rows = [...this.document.querySelectorAll(selector)].filter((el: any) => {
      const content = tidy(el.textContent);
      return typeof text === 'string' ? content.includes(text) : text.test(content);
    });
    if (rows.length === 0)
      throw new Error(`${this.who} at ${this.path}: nothing in the list says "${String(text)}".`);
    return rows.sort((a: any, b: any) => a.textContent.length - b.textContent.length)[0];
  }

  // --- Acting ---------------------------------------------------------------

  private use(el: any): void {
    Person.used.add(`${this.role} ${this.route} ${labelOf(el)}`);
    appendFileSync(
      path.join(runDir, 'actions.log'),
      `${new Date().toISOString()} ${this.who} ${this.path} ${getRole(el)} "${computeAccessibleName(el)}"\n`,
    );
  }

  async press(role: 'button' | 'link' | 'tab' | 'option', name: Name, within?: any): Promise<void> {
    const el = this.one(role, name, within);
    if (el.disabled)
      throw new Error(
        `${this.who} at ${this.path}: "${computeAccessibleName(el)}" can't be pressed.`,
      );
    this.use(el);
    el.dispatchEvent(
      new this.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    );
    // happy-dom does not submit a form from a dispatched click on every element; the page's own handler is the same.
    await this.settle();
  }

  async fill(label: Name, value: string, within?: any): Promise<void> {
    const el = this.controls(within ?? this.document).find(
      (candidate) =>
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(candidate.tagName) &&
        matches(computeAccessibleName(candidate), label),
    );
    if (!el) {
      const there = this.controls(within ?? this.document)
        .filter((c) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(c.tagName))
        .map((c) => computeAccessibleName(c));
      throw new Error(
        `${this.who} at ${this.path}: no field "${String(label)}". There are: ${there.join(' | ')}`,
      );
    }
    if (el.disabled || el.closest('fieldset[disabled]'))
      throw new Error(`${this.who} at ${this.path}: "${String(label)}" can't be edited.`);
    this.use(el);
    if (el.tagName === 'SELECT') {
      const option = [...el.options].find(
        (o: any) => tidy(o.textContent) === value || o.value === value,
      );
      if (!option)
        throw new Error(
          `${this.who} at ${this.path}: "${String(label)}" has no choice "${value}". There are: ${[...el.options].map((o: any) => tidy(o.textContent)).join(' | ')}`,
        );
      el.value = option.value;
      el.dispatchEvent(new this.window.Event('change', { bubbles: true }));
    } else {
      el.value = value;
      el.dispatchEvent(new this.window.Event('input', { bubbles: true }));
      el.dispatchEvent(new this.window.Event('change', { bubbles: true }));
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  /** Types in a rich-text box. Keystrokes there need a real browser, so the text goes in through the editor itself. */
  async write(text: string, within?: any): Promise<void> {
    const el = this.controls(within ?? this.document).find(
      (c) => c.getAttribute('contenteditable') === 'true',
    );
    if (!el?.editor) throw new Error(`${this.who} at ${this.path}: no text box to write in.`);
    this.use(el);
    el.editor.chain().focus('end').insertContent(text).run();
    await this.settle();
  }

  async tick(label: Name, on = true, within?: any): Promise<void> {
    const el = this.one('checkbox', label, within);
    if (el.checked === on) return;
    this.use(el);
    el.checked = on;
    el.dispatchEvent(new this.window.Event('change', { bubbles: true }));
    await this.settle();
  }

  static save(file: string): void {
    const before = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as {
          used: string[];
          seen: Record<string, string[]>;
        })
      : { used: [], seen: {} };
    const seen: Record<string, string[]> = { ...before.seen };
    for (const [key, names] of Person.seen)
      seen[key] = [...new Set([...(seen[key] ?? []), ...names])].sort();
    writeFileSync(
      file,
      JSON.stringify(
        { used: [...new Set([...before.used, ...Person.used])].sort(), seen },
        null,
        1,
      ),
    );
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}

export function routeOf(target: string): string {
  const pathname = new URL(target, webUrl).pathname;
  const parts = pathname.split('/').filter(Boolean);
  const uuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
  const known = new Set([
    'admin',
    'audiences',
    'bulletins',
    'campaigns',
    'directory',
    'settings',
    'login',
    'forgot-password',
    'reset-password',
    'verify-email',
  ]);
  if (parts.length > 0 && !known.has(parts[0] ?? ''))
    return parts.length > 1 ? '/:unit/:bulletin' : '/:unit';
  return `/${parts.map((part) => (uuid.test(part) ? ':id' : part)).join('/')}`;
}

/** What a control is, for the coverage list. A link to one record, or one choice in a list, counts as "one of these". */
function labelOf(el: any): string {
  const role = getRole(el) ?? '';
  const href: string = el.getAttribute('href') ?? '';
  const record = /^\/(\w+)\/(?:\w+\/)?[0-9a-f-]{36}$/.exec(href)?.[1];
  if (record) return `link: (one of the ${record})`;
  if (role === 'option') return 'option: (one of the choices)';
  if (/^\/[a-z0-9]+$/.test(href) && computeAccessibleName(el) === href)
    return 'link: (a public page)';
  if (/^\/[a-z0-9]+\/[0-9a-f-]{36}$/.test(href)) return 'link: (one bulletin)';
  return `${role}: ${generic(computeAccessibleName(el))}`;
}

/** Drops names, dates and ids from a control's name so "Set password for jo" counts once. */
export function generic(name: string): string {
  return name
    .replace(/[0-9a-f]{8}…/g, '…')
    .replace(/\d+/g, '#')
    .slice(0, 80);
}
