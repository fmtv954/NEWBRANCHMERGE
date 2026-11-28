import { useState } from 'react';
import { Button, Input } from '@librechat/client';
import {
  useRevokeUserKeyMutation,
  useUpdateUserKeysMutation,
} from 'librechat-data-provider/react-query';
import { useLocalize, useUserKey, useAuthContext } from '~/hooks';
import useProviderKeys from '../ProviderKeys/useProviderKeys';
import { useGetEndpointsQuery } from '~/data-provider';

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function OpenRouterConnection({
  endpoint,
  onConnected,
}: {
  endpoint: string;
  onConnected?: () => void;
}) {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const { getExpiry, checkExpiry } = useUserKey(endpoint);
  const save = useUpdateUserKeysMutation();
  const disconnect = useRevokeUserKeyMutation(endpoint);
  const [flow, setFlow] = useState<{
    verifier: string;
    url: string;
    expires: number;
    userId: string;
  }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const connected = Boolean(getExpiry()) && checkExpiry();

  async function begin() {
    if (!user?.id) return;
    setBusy(true);
    setFailed(false);
    try {
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const url = new URL('https://openrouter.ai/auth');
      url.searchParams.set('code_challenge', base64url(new Uint8Array(hash)));
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('key_label', 'LibreChat');
      setFlow({ verifier, url: url.href, expires: Date.now() + 600000, userId: user.id });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!flow || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (flow.userId !== user?.id || Date.now() >= flow.expires) throw new Error();
      const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code.trim(),
          code_verifier: flow.verifier,
          code_challenge_method: 'S256',
        }),
      });
      if (!response.ok) throw new Error();
      const { key } = await response.json();
      if (typeof key !== 'string' || !key.trim()) throw new Error();
      await save.mutateAsync({
        name: endpoint,
        value: JSON.stringify({ apiKey: key }),
        expiresAt: '',
      });
      onConnected?.();
    } catch {
      setFailed(true);
    } finally {
      setFlow(undefined);
      setCode('');
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <span className="font-medium">{endpoint}</span>
      <span className="text-text-secondary text-sm">
        {localize('com_workspace_provider_billing')}
      </span>
      {connected && <span>{localize('com_ui_pr_account_connected')}</span>}
      {flow ? (
        <>
          <a className="text-link underline" href={flow.url} target="_blank" rel="noreferrer">
            {localize('com_workspace_provider_authorize')}
          </a>
          <Input
            type="password"
            autoComplete="off"
            aria-label={localize('com_workspace_provider_code')}
            placeholder={localize('com_workspace_provider_code')}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <Button type="button" size="sm" disabled={busy || !code.trim()} onClick={finish}>
            {localize('com_ui_continue')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setFlow(undefined);
              setCode('');
            }}
          >
            {localize('com_ui_cancel')}
          </Button>
        </>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || disconnect.isLoading}
          onClick={begin}
        >
          {localize('com_workspace_provider_signin')}
        </Button>
      )}
      {connected && !flow && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy || disconnect.isLoading}
          onClick={() => disconnect.mutate(undefined)}
        >
          {localize('com_ui_pr_account_disconnect')}
        </Button>
      )}
      {(failed || disconnect.isError) && (
        <span role="alert">{localize('com_workspace_provider_error')}</span>
      )}
    </div>
  );
}

export default function OpenRouterAccounts() {
  const { data } = useGetEndpointsQuery();
  const endpoints = useProviderKeys();
  return (
    <>
      {endpoints
        .filter((name) => data?.[name]?.openRouterAccountLink)
        .map((name) => (
          <OpenRouterConnection key={name} endpoint={name} />
        ))}
    </>
  );
}
