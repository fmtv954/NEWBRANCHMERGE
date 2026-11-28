import { useMemo, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp, MessageSquarePlus, Search, Trash2 } from 'lucide-react';
import { EModelEndpoint, FileSources, QueryKeys, dataService } from 'librechat-data-provider';
import {
  Button,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import type { TFile } from 'librechat-data-provider';
import { useGetFiles, useUploadFileMutation } from '~/data-provider';
import { knowledgeBaseOpenAtom } from '~/store/workspace';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

export function KnowledgeBaseDialog() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useAtom(knowledgeBaseOpenAtom);
  const [filterQuery, setFilterQuery] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: rawFiles = [] } = useGetFiles<TFile[]>({ enabled: open });
  const uploadMut = useUploadFileMutation();

  const files = useMemo(() => {
    const list = Array.isArray(rawFiles) ? rawFiles : [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((f) => f.filename.toLowerCase().includes(q));
  }, [filterQuery, rawFiles]);

  const handleUpload = async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('file_id', crypto.randomUUID());
    formData.append('endpoint', EModelEndpoint.openAI);
    await uploadMut.mutateAsync(formData);
    await qc.invalidateQueries([QueryKeys.files]);
  };

  const handleDelete = async (file: TFile) => {
    await dataService.deleteFiles({
      files: [
        {
          file_id: file.file_id,
          filepath: file.filepath,
          source: file.source ?? FileSources.local,
          embedded: Boolean(file.embedded),
        },
      ],
    });
    await qc.invalidateQueries([QueryKeys.files]);
  };

  const handleStartIsolatedChat = (file: TFile) => {
    setOpen(false);
    navigate('/c/new');
    setTimeout(() => {
      const textarea = document.getElementById(mainTextareaId) as HTMLTextAreaElement | null;
      if (textarea) {
        const seed = `Please analyze the uploaded document "${file.filename}", summarize its key findings, and suggest next explorations.`;
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value',
        )?.set;
        setter?.call(textarea, seed);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.focus();
      }
    }, 150);
  };

  return (
    <OGDialog open={open} onOpenChange={setOpen}>
      <OGDialogContent className="flex max-h-screen w-11/12 max-w-2xl flex-col overflow-hidden">
        <OGDialogHeader>
          <div className="flex items-center justify-between gap-2 pe-6">
            <OGDialogTitle>{localize('com_workspace_kb_title')}</OGDialogTitle>

            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) {
                  void handleUpload(picked);
                  e.target.value = '';
                }
              }}
            />
            <Button
              size="sm"
              disabled={uploadMut.isLoading}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp className="icon-xs" />
              <span>{localize('com_workspace_kb_upload')}</span>
            </Button>
          </div>
        </OGDialogHeader>

        <div className="flex flex-col gap-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <Search className="text-text-secondary size-3.5 shrink-0" />
            <Input
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={localize('com_workspace_kb_search')}
            />
          </div>

          <div className="max-h-80 space-y-2 overflow-y-auto">
            {files.length === 0 ? (
              <div className="text-text-secondary rounded-xl border border-dashed p-6 text-center">
                {localize('com_workspace_kb_empty')}
              </div>
            ) : (
              files.map((file) => (
                <div
                  key={file.file_id}
                  className="bg-surface-secondary border-border-light flex items-center justify-between gap-2 rounded-xl border p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-text-primary truncate font-semibold">{file.filename}</div>
                    <div className="text-text-muted">
                      {localize('com_workspace_kb_size_kb', {
                        kb: Math.max(1, Math.round((file.bytes ?? 0) / 1024)),
                      })}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleStartIsolatedChat(file)}
                    >
                      <MessageSquarePlus className="icon-xs" />
                      <span>{localize('com_workspace_kb_start_chat')}</span>
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={localize('com_workspace_close')}
                      onClick={() => void handleDelete(file)}
                    >
                      <Trash2 className="icon-xs" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
