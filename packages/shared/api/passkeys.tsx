'use client';
import { useEffect, useState, type FormEvent } from 'react';
import type { ApiResponse } from './client';

type Surface = 'admin' | 'shop';
interface Client {
  post<T>(path: string, data: unknown): Promise<ApiResponse<T>>;
}
type KeyItem = { id: string; createdAt: string };
type Options<T> = { transactionId: string; options: T };
const prefix = (surface: Surface) =>
  surface === 'admin' ? '/admin/auth/passkeys/' : '/auth/passkeys/';
async function post<T>(
  client: Client,
  surface: Surface,
  action: string,
  data: object = {}
): Promise<T> {
  const result = await client.post<T>(prefix(surface) + action, {
    ...data,
    surface,
  });
  if (!result.success || !result.data)
    throw new Error('Passkey request failed');
  return result.data;
}
type Tokens = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
};
export async function passkeyLogin(client: Client, surface: Surface) {
  const { startAuthentication } = await import('@simplewebauthn/browser');
  const tx = await post<
    Options<Parameters<typeof startAuthentication>[0]['optionsJSON']>
  >(client, surface, 'login/options');
  const credential = await startAuthentication({ optionsJSON: tx.options });
  const result = await client.post<Tokens>(prefix(surface) + 'login/verify', {
    surface,
    transactionId: tx.transactionId,
    credential,
  });
  if (
    !result.success ||
    !result.data?.access_token ||
    !result.data.refresh_token
  )
    throw new Error('Passkey sign-in failed');
  return result;
}
type Props = {
  client: Client;
  surface: Surface;
  locale: string;
  disabled?: boolean;
  onLogin?: () => Promise<void>;
};
export function PasskeyControls({
  client,
  surface,
  locale,
  disabled,
  onLogin,
}: Props) {
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const [keys, setKeys] = useState<KeyItem[] | null>(null),
    [action, setAction] = useState<KeyItem | 'add' | null>(null);
  const supported = () =>
    !!(
      window.isSecureContext &&
      window.PublicKeyCredential &&
      navigator.credentials
    );
  const t = (en: string, cn: string, tw: string) =>
    locale.startsWith('zh') ? (/Hant|TW|HK/i.test(locale) ? tw : cn) : en;
  useEffect(() => {
    let active = true;
    if (
      process.env.NEXT_PUBLIC_JIFFOO_DEPLOYMENT !== 'self-hosted' &&
      supported()
    ) {
      void post<{ enabled: boolean }>(client, surface, 'status')
        .then((data) => {
          if (active) setReady(data.enabled === true);
        })
        .catch(() => {
          if (active) setReady(false);
        });
    }
    return () => {
      active = false;
    };
  }, [client, surface]);
  if (!ready) return null;
  const pending = busy || disabled;
  const load = async () =>
    setKeys(
      (await post<{ passkeys: KeyItem[] }>(client, surface, 'list')).passkeys
    );
  const run = async (task: () => Promise<void>) => {
    if (pending) return;
    setBusy(true);
    setMessage('');
    try {
      await task();
    } catch (e) {
      setMessage(
        e instanceof Error && e.name === 'NotAllowedError'
          ? t('Cancelled or timed out.', '已取消或超时。', '已取消或逾時。')
          : t(
              'Could not complete the request. Check your password or retry.',
              '操作未完成，请检查密码或重试。',
              '操作未完成，請檢查密碼或重試。'
            )
      );
    } finally {
      setBusy(false);
    }
  };
  const confirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!action || pending) return;
    const password = new FormData(event.currentTarget).get('password');
    event.currentTarget.reset();
    void run(async () => {
      if (action === 'add') {
        const { startRegistration } = await import('@simplewebauthn/browser');
        const tx = await post<
          Options<Parameters<typeof startRegistration>[0]['optionsJSON']>
        >(client, surface, 'register/options', { password });
        const credential = await startRegistration({ optionsJSON: tx.options });
        await post(client, surface, 'register/verify', {
          transactionId: tx.transactionId,
          credential,
        });
      } else await post(client, surface, 'remove', { id: action.id, password });
      setAction(null);
      setKeys(null);
      await load();
      setMessage(
        t('Passkeys updated.', '通行密钥已更新。', '通行密鑰已更新。')
      );
    });
  };
  const button =
    'rounded-xl border border-current px-4 py-2 text-sm font-medium disabled:opacity-50';
  const add = t('Add a passkey', '添加通行密钥', '新增通行密鑰'),
    remove = t('Remove', '移除', '移除');
  return (
    <section className="mx-auto w-full max-w-lg space-y-3 py-3 text-sm">
      {onLogin ? (
        <button
          type="button"
          className={button + ' w-full'}
          disabled={pending}
          onClick={() => void run(onLogin)}
        >
          {t('Sign in with a passkey', '使用通行密钥登录', '使用通行密鑰登入')}
        </button>
      ) : (
        <>
          <button
            type="button"
            className={button}
            disabled={pending}
            onClick={() => void run(load)}
          >
            {t('Manage passkeys', '管理通行密钥', '管理通行密鑰')}
          </button>
          {keys && (
            <>
              <p>
                {t(
                  'Save your passkey in Bitwarden or on this device.',
                  '可以保存到 Bitwarden 或当前设备。',
                  '可儲存到 Bitwarden 或目前裝置。'
                )}
              </p>
              {keys.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2"
                >
                  <span>
                    {new Date(item.createdAt).toLocaleString(locale)} ·{' '}
                    {item.id.slice(-6)}
                  </span>
                  <button
                    className={button}
                    type="button"
                    disabled={pending}
                    onClick={() => setAction(item)}
                  >
                    {remove}
                  </button>
                </div>
              ))}
              {!action ? (
                <button
                  type="button"
                  disabled={pending}
                  className={button}
                  onClick={() => setAction('add')}
                >
                  {add}
                </button>
              ) : (
                <form
                  key={action === 'add' ? 'add' : action.id}
                  onSubmit={confirm}
                  className="space-y-2"
                >
                  <label>
                    {t('Current password', '当前密码', '目前密碼')}
                    <input
                      autoComplete="current-password"
                      name="password"
                      type="password"
                      required
                      disabled={pending}
                      className="block w-full rounded-lg border p-2"
                    />
                  </label>
                  <button className={button} type="submit" disabled={pending}>
                    {action === 'add'
                      ? add
                      : remove + ' · ' + action.id.slice(-6)}
                  </button>
                  <button
                    type="button"
                    className="px-4"
                    disabled={pending}
                    onClick={() => setAction(null)}
                  >
                    {t('Cancel', '取消', '取消')}
                  </button>
                </form>
              )}
            </>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
