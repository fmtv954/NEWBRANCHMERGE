import { useEffect, useState } from 'react';
import { Button } from '@librechat/client';
import { QueryKeys, request } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalize, useAuthContext } from '~/hooks';

const path = '/api/workspace/chatgpt-plan';

export default function ChatGPTPlan() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [reply, setReply] = useState('');
  const status = useQuery<{ connected: boolean }>(
    ['workspaceChatGPTPlan', user?.id],
    () => request.get(path),
    {
      enabled: Boolean(user),
      retry: false,
      refetchInterval: url ? 2500 : false,
    },
  );
  const queryClient = useQueryClient();
  const connected = status.data?.connected;
  useEffect(() => {
    if (connected != null) void queryClient.invalidateQueries([QueryKeys.name, 'ChatGPT Plan']);
    if (connected) setUrl('');
  }, [connected, queryClient]);
  if (!status.data) return null;
  async function act(action: 'start' | 'test' | 'disconnect') {
    setBusy(true);
    setError(false);
    setReply('');
    try {
      if (action === 'start') {
        const result: { url: string } = await request.post(path + '/start', {});
        setUrl(result.url);
      } else if (action === 'test') {
        const result: { model: string; text: string } = await request.post(path + '/test', {});
        setReply(result.model + ' · ' + result.text);
        setUrl('');
      } else {
        await request.delete(path);
        setUrl('');
      }
      await status.refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <span className="font-medium">{localize('com_workspace_chatgpt_label')}</span>
      <span className="text-text-secondary text-sm">{localize('com_workspace_chatgpt_usage')}</span>
      {status.data.connected ? (
        <>
          <span>{localize('com_ui_pr_account_connected')}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act('test')}>
            {localize('com_workspace_chatgpt_test')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => act('disconnect')}>
            {localize('com_ui_pr_account_disconnect')}
          </Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act('start')}>
            {localize('com_workspace_chatgpt_start')}
          </Button>
          {url && (
            <a className="text-link underline" href={url} target="_blank" rel="noreferrer">
              {localize('com_workspace_chatgpt_authorize')}
            </a>
          )}
        </>
      )}
      {error && <span role="alert">{localize('com_workspace_chatgpt_error')}</span>}
      {reply && <span role="status">{reply}</span>}
    </div>
  );
}
