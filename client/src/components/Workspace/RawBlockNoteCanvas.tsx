import { useEffect, useMemo, useRef } from 'react';
import { BlockNoteView } from '@blocknote/shadcn';
import { BlockNoteSchema, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactInlineContentSpec, useCreateBlockNote } from '@blocknote/react';
import '@blocknote/shadcn/style.css';
import { Scissors } from 'lucide-react';
import { Button } from '@librechat/client';
import { hasMultipleSentences, splitMarkdownIntoSentences } from '@librechat/workspace-core';
import { useLocalize } from '~/hooks';

const CitationBadgeSpec = createReactInlineContentSpec(
  {
    type: 'citationBadge',
    propSchema: {
      citationId: { default: '' },
      label: { default: '[1]' },
      status: { default: 'supported' },
    },
    content: 'none',
  },
  {
    render: (props) => {
      const status = props.inlineContent.props.status;
      const badgeTone =
        status === 'contradicted'
          ? 'bg-status-error-subtle text-status-error-strong border-status-error-border'
          : 'bg-status-success-subtle text-status-success-strong border-status-success-border';
      return (
        <span
          data-citation-id={props.inlineContent.props.citationId}
          className={`mx-0.5 inline-flex cursor-pointer items-center rounded-sm border px-1 text-xs font-semibold ${badgeTone}`}
        >
          {props.inlineContent.props.label}
        </span>
      );
    },
  },
);

export const rawWorkspaceBlockNoteSchema = BlockNoteSchema.create({
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    citationBadge: CitationBadgeSpec,
  },
});

export interface RawBlockNoteCanvasProps {
  markdown: string;
  variant?: 'raw' | 'studio';
  editable?: boolean;
  onChangeMarkdown?: (nextMarkdown: string) => void;
  showSentenceSplitHelper?: boolean;
}

export function RawBlockNoteCanvas({
  markdown,
  variant = 'raw',
  editable = true,
  onChangeMarkdown,
  showSentenceSplitHelper = false,
}: RawBlockNoteCanvasProps) {
  const localize = useLocalize();
  const lastLoadedRef = useRef<string>('');
  const internalEditRef = useRef<boolean>(false);

  const editor = useCreateBlockNote({
    schema: rawWorkspaceBlockNoteSchema,
  });

  useEffect(() => {
    if (internalEditRef.current) {
      internalEditRef.current = false;
      return;
    }
    if (markdown === lastLoadedRef.current) {
      return;
    }
    lastLoadedRef.current = markdown;
    try {
      const parsed = editor.tryParseMarkdownToBlocks(markdown || '');
      if (parsed.length > 0) {
        editor.replaceBlocks(editor.document, parsed);
      }
    } catch {
      // Preserve existing editor state if partial markdown fails transient parse
    }
  }, [editor, markdown]);

  const canSplitFirstMultiSentenceParagraph = useMemo(
    () => showSentenceSplitHelper && editable && hasMultipleSentences(markdown),
    [editable, markdown, showSentenceSplitHelper],
  );

  const handleSplitParagraphSentences = () => {
    const blocks = editor.document;
    let changed = false;
    const expanded = blocks.flatMap((blk) => {
      if (blk.type !== 'paragraph' || changed) {
        return [blk];
      }
      const blkMd = editor.blocksToMarkdownLossy([blk]).trim();
      const parts = splitMarkdownIntoSentences(blkMd);
      if (parts.length < 2) {
        return [blk];
      }
      changed = true;
      return parts.flatMap((part) => editor.tryParseMarkdownToBlocks(part));
    });
    if (changed) {
      editor.replaceBlocks(editor.document, expanded);
      const nextMd = editor.blocksToMarkdownLossy(editor.document).trim();
      lastLoadedRef.current = nextMd;
      onChangeMarkdown?.(nextMd);
    }
  };

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  return (
    <div className={variant === 'raw' ? 'workspace-bn-raw w-full' : 'workspace-bn-studio w-full'}>
      {canSplitFirstMultiSentenceParagraph && (
        <div className="mb-1.5 flex justify-end">
          <Button size="sm" variant="ghost" onClick={handleSplitParagraphSentences}>
            <Scissors className="icon-xs" />
            <span>{localize('com_workspace_inline_split_sentences')}</span>
          </Button>
        </div>
      )}
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme={isDark ? 'dark' : 'light'}
        onChange={() => {
          if (!editable || !onChangeMarkdown) {
            return;
          }
          const nextMd = editor.blocksToMarkdownLossy(editor.document).trim();
          if (nextMd !== lastLoadedRef.current) {
            internalEditRef.current = true;
            lastLoadedRef.current = nextMd;
            onChangeMarkdown(nextMd);
          }
        }}
      />
    </div>
  );
}
