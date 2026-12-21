'use client';

import { useEffect, useRef, useState } from 'react';
import { CHANNEL, VERSION, messageBudget, parseEnvelope, randomNonce, type Envelope, type Plain } from '../../../plugin-bridge/src/protocol';
import type { PageContext } from '../../../plugin-bridge/src/index';
import { pluginThemeNeutralName, pluginThemeVariables } from './theme-vars';
import { pageState, pageStateKey } from './view-state';
import { frameViewportHeight } from './frame-layout';

export type ShellSession = { sessionId: string; frameUrl: string; pluginToken: string; expiresAt: string;
  guestSecret: string | null; context: Pick<PageContext, 'customer' | 'admin' | 'page'> };
export type ShellTransport = (path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown) => Promise<unknown>;
export type ShellLabels = { loading: string; unavailable: string; retry: string; save: string; cancel: string; download: string };
type Props = { slug: string; pageId: string; title: string; surface: 'shop' | 'admin'; locale: string;
  currency: string; store: PageContext['store']; allowedPaths: string[]; labels: ShellLabels;
  transport: ShellTransport; navigate: (path: string) => void; signIn: () => void; checkout: (id: string) => void };

function object(value: Plain | undefined): Record<string, Plain> {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('VALIDATION_ERROR');
  return value;
}
function exact(value: Record<string, Plain>, keys: string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('VALIDATION_ERROR');
}

/** Accept exactly one canonically encoded product slug in the current locale. */
export function isCanonicalProductTarget(path: unknown, locale: string): path is string {
  if (typeof path !== 'string' || !['en', 'zh-Hans', 'zh-Hant'].includes(locale)) return false;
  const prefix = `/${locale}/products/`;
  if (!path.startsWith(prefix)) return false;
  const encoded = path.slice(prefix.length);
  try {
    const slug = decodeURIComponent(encoded);
    return !!slug && slug !== '.' && slug !== '..' && !/[\\/%?#:\u0000-\u001f\u007f]/.test(slug)
      && encodeURIComponent(slug) === encoded;
  } catch { return false; }
}

/**
 * The refresh failures that end the page.
 *
 * A revoked session, a session that reached the end of its lifetime, a
 * forbidden origin, a token Core no longer accepts, a plugin that is gone and
 * a Core that is in maintenance end the page: the frame cannot work without
 * them. Every other failure is transient — a rate limit, a network error, a
 * Core that is busy — and the page keeps its session, its frame and the state
 * the customer entered.
 */
const fatalRefreshCodes = new Set([
  'PLUGIN_PAGE_SESSION_REVOKED', 'PLUGIN_PAGE_SESSION_EXPIRED', 'SESSION_REVOKED', 'INVALID_TOKEN', 'FORBIDDEN',
  'PLUGIN_PAGE_ORIGIN_FORBIDDEN', 'NOT_FOUND', 'PLUGIN_MAINTENANCE',
]);

/**
 * The catalogue code of a failure.
 *
 * The shell of the storefront puts the code in the message of the error, the
 * shell of the admin puts it in the code of the error, so both are read.
 */
function failureCode(error: unknown): string {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(message) ? message : '';
}

/** Whether a failed refresh ends the page or only the refresh. */
export function refreshFailureEndsPage(error: unknown): boolean {
  return fatalRefreshCodes.has(failureCode(error));
}

/** Whether Core refused the refresh because the budget of the session is spent. */
export function refreshWasRateLimited(error: unknown): boolean {
  return failureCode(error) === 'RATE_LIMITED';
}

/** The code the plugin sees for a failed action. */
function actionErrorCode(error: unknown): string {
  return failureCode(error) || 'PLUGIN_PAGE_ACTION_FAILED';
}

/** The frame exists only within this dedicated page component. */
export function PluginPageShell(props: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const downloadDialog = useRef<HTMLDialogElement>(null);
  const [session, setSession] = useState<ShellSession | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [height, setHeight] = useState(600);
  const [notice, setNotice] = useState('');
  const [prompt, setPrompt] = useState<{ reference: string; sessionId: string } | null>(null);
  const control = useRef<{ loaded: () => void; changed: () => void; save: (reference: string) => Promise<void> } | null>(null);
  const currentProps = useRef(props);
  currentProps.current = props;

  useEffect(() => {
    let disposed = false;
    let active: ShellSession | null = null;
    let binding: { source: Window; nonce: string; sessionId: string } | null = null;
    let loadCount = 0;
    let outstanding = 0;
    const pendingIds = new Set<string>();
    let subscribed = false;
    let revision = 0;
    const inbound = messageBudget();
    const outbound = messageBudget();
    const resizeRate = messageBudget(10);
    const toastRate = messageBudget(3);
    const downloadRate = messageBudget(3);
    const clipboardRate = messageBudget(3);
    const base = `/plugin-pages/${props.slug}`;
    const path = (suffix = '') => `${base}/sessions/${active!.sessionId}${suffix}`;
    const auth = () => active?.guestSecret ? { guestSecret: active.guestSecret } : {};

    function post(message: Omit<Envelope, 'channel' | 'version' | 'sessionId' | 'nonce'>, expected = binding) {
      if (!disposed && expected && expected === binding && frame.current?.contentWindow === expected.source && outbound()) {
        const envelope = { channel: CHANNEL, version: VERSION, sessionId: expected.sessionId, nonce: expected.nonce, ...message };
        if (parseEnvelope(envelope)) expected.source.postMessage(envelope, '*');
      }
    }
    function stop(showError = false) {
      if (disposed) return;
      post({ id: crypto.randomUUID(), type: 'bridge.close' });
      disposed = true;
      binding = null;
      setSession(null); setPrompt(null);
      if (showError) setError(true);
      if (active) void currentProps.current.transport(path(), 'DELETE', auth()).catch(() => undefined);
      active = null;
    }
    function context(): PageContext {
      const { locale, currency, store, surface } = currentProps.current;
      const css = getComputedStyle(document.documentElement);
      // The theme of the host page lives in the `:root` of the host document.
      // A plugin page runs in an opaque frame, so the values are read here and
      // sent across; every theme variable of the surface travels under its own
      // name and under its neutral name, so a plugin that serves both surfaces
      // reads one name for the same role.
      const themeTokens: Record<string, string> = {};
      for (const name of ['--background', '--foreground', '--primary', '--primary-foreground'])
        themeTokens[name] = css.getPropertyValue(name).trim().slice(0, 200);
      for (const name of pluginThemeVariables(surface)) {
        const value = css.getPropertyValue(name).trim();
        if (!value) continue;
        themeTokens[name] = value.slice(0, 200);
        themeTokens[pluginThemeNeutralName(name)] = value.slice(0, 200);
      }
      return { ...active!.context, locale, currency, store: { ...store, url: new URL(store.url, location.origin).href }, themeTokens,
        colorMode: css.colorScheme === 'dark' ? 'dark' : 'light',
        capabilities: ['context.get', 'context.subscribe', 'token.refresh', 'navigate', 'auth.signIn', 'frame.resize', 'toast.show', 'file.download', 'clipboard.write',
          ...(surface === 'shop' ? ['cart.add', 'checkout.open', 'commerce.product.open'] : ['customers.open', 'pageState.get', 'pageState.set', 'pageState.clear'])] };
    }
    function changed() {
      if (active && subscribed) post({ id: crypto.randomUUID(), type: 'context.changed', payload: { revision: ++revision, context: context() as unknown as Plain } });
    }
    async function refresh(expected: typeof binding) {
      if (!active || !expected) throw new Error('SESSION_REVOKED');
      let result: { pluginToken: string; expiresAt: string; context: ShellSession['context'] };
      try {
        result = await currentProps.current.transport(path('/refresh'), 'POST', auth()) as { pluginToken: string; expiresAt: string; context: ShellSession['context'] };
      } catch (error) {
        if (disposed || binding !== expected || frame.current?.contentWindow !== expected.source) throw new Error('SESSION_REVOKED');
        // A spent budget does not cost the plugin its token: the token the
        // shell holds is still valid, so the shell answers with it and the
        // plugin keeps working. The next refresh may answer with a new one.
        if (refreshWasRateLimited(error) && active.expiresAt && Date.parse(active.expiresAt) > Date.now() + 5_000) {
          return { pluginToken: active.pluginToken, expiresAt: active.expiresAt };
        }
        throw error;
      }
      if (disposed || binding !== expected || frame.current?.contentWindow !== expected.source) throw new Error('SESSION_REVOKED');
      active.pluginToken = result.pluginToken;
      active.expiresAt = result.expiresAt;
      active.context = result.context;
      changed();
      return { pluginToken: result.pluginToken, expiresAt: result.expiresAt };
    }
    async function action(message: Envelope): Promise<Plain> {
      switch (message.type) {
        case 'clipboard.write': {
          const args = object(message.payload); exact(args, ['text']);
          if (typeof args.text !== 'string' || args.text.length > 4096) throw new Error('VALIDATION_ERROR');
          if (disposed || !active || !binding || binding.sessionId !== active.sessionId
            || binding.source !== frame.current?.contentWindow || Date.parse(active.expiresAt) <= Date.now()
            || document.activeElement !== frame.current || !document.hasFocus() || !navigator.userActivation?.isActive)
            throw new Error('FORBIDDEN');
          if (!clipboardRate()) throw new Error('RATE_LIMITED');
          await navigator.clipboard.writeText(args.text);
          return { written: true };
        }
        case 'pageState.get':
        case 'pageState.set':
        case 'pageState.clear': {
          if (disposed || props.surface !== 'admin' || !active?.context.admin || active.context.customer) throw new Error('FORBIDDEN');
          const args = object(message.payload); exact(args, message.type === 'pageState.set' ? ['value'] : []);
          return pageState(window.localStorage, pageStateKey(currentProps.current.store.id, active.context.admin.id, props.slug, active.context.page.id), message.type, args.value);
        }
        case 'context.get': return context() as unknown as Plain;
        case 'context.subscribe': subscribed = true; changed(); return { subscribed: true };
        case 'token.refresh': return await refresh(binding);
        case 'frame.resize': {
          const args = object(message.payload); exact(args, ['height']);
          if (!Number.isInteger(args.height) || typeof args.height !== 'number') throw new Error('VALIDATION_ERROR');
          if (resizeRate()) setHeight(Math.max(240, Math.min(2000, args.height)));
          return { availableHeight: frame.current ? frameViewportHeight(frame.current, window.innerHeight) : 240 };
        }
        case 'toast.show': {
          const args = object(message.payload); exact(args, ['message', 'severity']);
          if (typeof args.message !== 'string' || args.message.length > 300 || /[<>\u0000-\u001f]/.test(args.message)
            || !['info', 'success', 'error'].includes(String(args.severity))) throw new Error('VALIDATION_ERROR');
          if (toastRate()) setNotice(args.message);
          return null;
        }
        case 'navigate': {
          const args = object(message.payload); exact(args, ['path']);
          if (typeof args.path !== 'string' || !args.path.startsWith('/') || /[%\\?#:]|\/\/|\.{2}|[\u0000-\u0020]/.test(args.path)
            || !currentProps.current.allowedPaths.includes(args.path)) throw new Error('FORBIDDEN');
          currentProps.current.navigate(`/${currentProps.current.locale}${args.path}`); stop(); return null;
        }
        case 'customers.open': {
          if (props.surface !== 'admin' || !active?.context.admin) throw new Error('FORBIDDEN');
          const args = object(message.payload); exact(args, ['customerId']);
          if (typeof args.customerId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(args.customerId)) throw new Error('VALIDATION_ERROR');
          const target = await currentProps.current.transport(path('/customer-target'), 'POST', args) as { path: string };
          if (disposed) throw new Error('SESSION_REVOKED');
          if (target.path !== `/customers/${encodeURIComponent(args.customerId)}`) throw new Error('FORBIDDEN');
          currentProps.current.navigate(`/${currentProps.current.locale}${target.path}`); stop(); return null;
        }
        case 'commerce.product.open': {
          if (props.surface !== 'shop') throw new Error('FORBIDDEN');
          const args = object(message.payload); exact(args, ['variantId']);
          if (typeof args.variantId !== 'string' || !/^c[a-z0-9]{24}$/.test(args.variantId)) throw new Error('VALIDATION_ERROR');
          const target = await currentProps.current.transport(path('/product-target'), 'POST', { ...args, locale: currentProps.current.locale, ...auth() }) as { path: string };
          if (disposed) throw new Error('SESSION_REVOKED');
          if (!isCanonicalProductTarget(target.path, currentProps.current.locale)) throw new Error('FORBIDDEN');
          currentProps.current.navigate(target.path); stop(); return null;
        }
        case 'auth.signIn': currentProps.current.signIn(); stop(); return null;
        case 'cart.add': {
          if (props.surface !== 'shop') throw new Error('FORBIDDEN');
          if (!active?.context.customer) { currentProps.current.signIn(); stop(); return null; }
          const args = object(message.payload); exact(args, ['variantId', 'quantity']);
          if (typeof args.variantId !== 'string' || !/^c[a-z0-9]{24}$/.test(args.variantId)
            || typeof args.quantity !== 'number' || !Number.isSafeInteger(args.quantity) || args.quantity < 1 || args.quantity > 999) throw new Error('VALIDATION_ERROR');
          await currentProps.current.transport(path('/cart'), 'POST', args);
          if (disposed) throw new Error('SESSION_REVOKED');
          window.dispatchEvent(new Event('cart-updated'));
          return { added: true };
        }
        case 'checkout.open': {
          if (props.surface !== 'shop') throw new Error('FORBIDDEN');
          if (!active?.context.customer) { currentProps.current.signIn(); stop(); return null; }
          const origin = await currentProps.current.transport(`${base}/purchase-origins`, 'POST', { pageId: props.pageId, path: active.context.page.path }) as { id: string };
          if (disposed) throw new Error('SESSION_REVOKED');
          currentProps.current.checkout(origin.id); stop(); return null;
        }
        case 'file.download': {
          const args = object(message.payload); exact(args, ['reference']);
          if (!active || !active.context.customer && !active.context.admin) throw new Error('FORBIDDEN');
          if (typeof args.reference !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(args.reference)) throw new Error('VALIDATION_ERROR');
          if (!downloadRate()) throw new Error('RATE_LIMITED');
          setPrompt({ reference: args.reference, sessionId: active.sessionId });
          return { prompted: true };
        }
        case 'bridge.close': stop(); return null;
        default: throw new Error('FORBIDDEN');
      }
    }
    function receive(event: MessageEvent) {
      if (disposed || !active || loadCount !== 1 || event.origin !== 'null' || event.source !== frame.current?.contentWindow || !inbound()) return;
      const message = parseEnvelope(event.data);
      if (!message) return;
      if (message.type === 'bridge.hello') {
        if (binding) return;
        const payload = message.payload as Record<string, Plain> | undefined;
        if (!payload || !Array.isArray(payload.supportedVersions) || !payload.supportedVersions.includes(1)) return;
        if (!binding) binding = { source: event.source as Window, nonce: randomNonce(), sessionId: active.sessionId };
        post({ id: message.id, type: 'bridge.welcome', payload: { context: context() as unknown as Plain, pluginToken: active.pluginToken, expiresAt: active.expiresAt } });
        return;
      }
      if (!binding || message.sessionId !== binding.sessionId || message.nonce !== binding.nonce || outstanding >= 32 || pendingIds.has(message.id)) return;
      const expected = binding;
      outstanding++;
      pendingIds.add(message.id);
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('ACTION_TIMEOUT')), 10_000); });
      void Promise.race([action(message), timeout]).then(result => post({ id: message.id, type: message.type, result }, expected), (error: unknown) => {
        post({ id: message.id, type: message.type, error: { code: actionErrorCode(error), message: 'The action could not be completed.' } }, expected);
        // A refused refresh does not end the page: the plugin keeps its
        // session and its state, and the next refresh may answer. Only a
        // revoked session does.
        if (message.type === 'token.refresh' && refreshFailureEndsPage(error)) stop(true);
      }).finally(() => { clearTimeout(timer); outstanding--; pendingIds.delete(message.id); });
    }
    const observer = new MutationObserver(changed);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode', 'data-shop-dark-available', 'data-admin-dark-available'] });
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    colorScheme.addEventListener('change', changed);
    window.addEventListener('message', receive);
    window.addEventListener('resize', changed);
    const signOut = () => stop();
    window.addEventListener('jiffoo:identity-changing', signOut);
    // The shell keeps the token of the page alive. A refresh that Core
    // refuses for a while — a rate limit, a network error — leaves the page
    // running: the session, the frame and the state of the customer survive,
    // and the next tick tries again.
    const refreshTimer = setInterval(() => { if (binding) void refresh(binding).catch((error: unknown) => { if (refreshFailureEndsPage(error)) stop(true); }); }, 60_000);
    control.current = { loaded: () => { if (++loadCount > 1) stop(true); }, changed, save: async reference => {
      const expected = binding;
      if (!active || !expected) return;
      const result = await currentProps.current.transport(path('/download'), 'POST', { ...auth(), reference }) as { url: string };
      if (disposed || expected !== binding) return;
      const url = new URL(result.url, location.origin);
      if (url.origin !== location.origin || !/^\/plugin-downloads\/[a-zA-Z0-9_-]+$/.test(url.pathname)) throw new Error('FORBIDDEN');
      const anchor = document.createElement('a'); anchor.href = url.href; anchor.download = ''; anchor.rel = 'noreferrer';
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); setPrompt(null);
    } };
    setError(false);
    void props.transport(`${base}/session`, 'POST', { surface: props.surface, pageId: props.pageId }).then(result => {
      const next = result as ShellSession;
      if (disposed) { void props.transport(`${base}/sessions/${next.sessionId}`, 'DELETE', next.guestSecret ? { guestSecret: next.guestSecret } : {}).catch(() => undefined); return; }
      const url = new URL(next.frameUrl);
      if (url.origin !== location.origin || !/^\/api\/v1\/plugin-assets\/[^/]+\/[a-f0-9]{64}\/.+\.html$/.test(url.pathname)) throw new Error('FORBIDDEN');
      active = next; setSession(next);
    }).catch(() => { if (!disposed) stop(true); });
    return () => { stop(); observer.disconnect(); clearInterval(refreshTimer); window.removeEventListener('message', receive);
      colorScheme.removeEventListener('change', changed);
      window.removeEventListener('jiffoo:identity-changing', signOut); window.removeEventListener('resize', changed); control.current = null; };
  }, [props.slug, props.pageId, props.surface, attempt]);

  useEffect(() => { control.current?.changed(); }, [props.locale, props.currency, props.store]);
  useEffect(() => {
    const dialog = downloadDialog.current;
    if (!dialog || !prompt || prompt.sessionId !== session?.sessionId) return;
    dialog.showModal();
    return () => dialog.close();
  }, [prompt, session?.sessionId]);

  return <section aria-label={props.title} style={props.surface === 'admin' ? { maxWidth: 1120, marginInline: 'auto', minWidth: 0 } : undefined}>
    <h1 style={{ fontSize: 26, fontWeight: 600, lineHeight: 1.3, margin: props.surface === 'admin' ? '0 0 6px' : '0 0 16px' }}>{props.title}</h1>
    {error ? <div role="alert"><p>{props.labels.unavailable}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>{props.labels.retry}</button></div>
      : !session ? <p role="status">{props.labels.loading}</p>
        : <iframe ref={frame} role="document" aria-label={props.title} title={props.title} src={session.frameUrl} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
          onLoad={() => control.current?.loaded()} style={{ display: 'block', width: '100%', maxWidth: '100%', height, border: 0 }} />}
    {notice && <p role="status">{notice}</p>}
    {prompt && prompt.sessionId === session?.sessionId && <dialog ref={downloadDialog} aria-label={props.labels.download}
      onCancel={() => setPrompt(null)} style={{ maxWidth: 'min(28rem, calc(100vw - 2rem))', padding: 24, borderRadius: 8, background: 'Canvas', color: 'CanvasText' }}>
      <p>{props.labels.download}</p><div style={{ display: 'flex', gap: 16, justifyContent: 'flex-end', marginTop: 16 }}>
        <button type="button" onClick={() => void control.current?.save(prompt.reference).catch(() => { setPrompt(null); setNotice(props.labels.unavailable); })}>{props.labels.save}</button>
        <button type="button" onClick={() => setPrompt(null)}>{props.labels.cancel}</button>
      </div>
    </dialog>}
  </section>;
}
