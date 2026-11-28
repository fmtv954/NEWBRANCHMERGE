import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { BlockNoteView } from '@blocknote/shadcn';
import { SideMenuExtension } from '@blocknote/core/extensions';
import { BlockNoteSchema, defaultInlineContentSpecs } from '@blocknote/core';
import {
  AddBlockButton,
  BlockColorsItem,
  DragHandleButton,
  DragHandleMenu,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  createReactInlineContentSpec,
  useBlockNoteEditor,
  useComponentsContext,
  useCreateBlockNote,
  useDictionary,
  useExtensionState,
} from '@blocknote/react';
import '@blocknote/shadcn/style.css';
import { Button } from '@librechat/client';
import { Plus, Scissors } from 'lucide-react';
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

function CanvasDragHandleMenu({ onDidSplit }: { onDidSplit: () => void }) {
  const localize = useLocalize();
  const editor = useBlockNoteEditor();
  const components = useComponentsContext();
  const dictionary = useDictionary();
  const hoveredBlockId = useExtensionState(SideMenuExtension, {
    editor,
    selector: (state) => state?.block.id,
  });
  const block = hoveredBlockId ? editor.getBlock(hoveredBlockId) : undefined;
  if (!components) {
    return null;
  }

  const MenuItem = components.Generic.Menu.Item;
  const blockMarkdown = block ? editor.blocksToMarkdownLossy([block]).trim() : '';
  const canSplit = block?.type === 'paragraph' && hasMultipleSentences(blockMarkdown);

  const handleSplit = () => {
    if (!block || block.type !== 'paragraph') {
      return;
    }
    const parts = splitMarkdownIntoSentences(blockMarkdown);
    if (parts.length < 2) {
      return;
    }
    const parsedBlocks = parts.flatMap((part) => editor.tryParseMarkdownToBlocks(part));
    if (parsedBlocks.length < 2) {
      return;
    }
    const [first, ...rest] = parsedBlocks;
    if (!first) {
      return;
    }
    editor.updateBlock(block, { content: first.content });
    if (rest.length > 0) {
      editor.insertBlocks(rest, block, 'after');
    }
    onDidSplit();
  };

  return (
    <DragHandleMenu>
      {canSplit ? (
        <MenuItem icon={<Scissors className="size-4" />} onClick={handleSplit}>
          {localize('com_workspace_inline_split_sentences')}
        </MenuItem>
      ) : null}
      <RemoveBlockItem>{dictionary.drag_handle.delete_menuitem}</RemoveBlockItem>
      <BlockColorsItem>{dictionary.drag_handle.colors_menuitem}</BlockColorsItem>
    </DragHandleMenu>
  );
}

export interface RawBlockNoteCanvasProps {
  markdown: string;
  originalMarkdown?: string;
  variant?: 'raw' | 'studio';
  editable?: boolean;
  onChangeMarkdown?: (nextMarkdown: string) => void;
  showSentenceSplitHelper?: boolean;
}

export function RawBlockNoteCanvas({
  markdown,
  originalMarkdown,
  variant = 'raw',
  editable = true,
  onChangeMarkdown,
}: RawBlockNoteCanvasProps) {
  const localize = useLocalize();
  const canvasId = useId();
  const lastLoadedRef = useRef<string>('');
  const internalEditRef = useRef<boolean>(false);
  const [changedBlockIds, setChangedBlockIds] = useState<string[]>([]);

  const editor = useCreateBlockNote({
    schema: rawWorkspaceBlockNoteSchema,
  });

  const emitMarkdownChange = useCallback(() => {
    if (!editable || !onChangeMarkdown) {
      return;
    }
    const nextMd = editor.blocksToMarkdownLossy(editor.document).trim();
    if (nextMd !== lastLoadedRef.current) {
      internalEditRef.current = true;
      lastLoadedRef.current = nextMd;
      onChangeMarkdown(nextMd);
    }
  }, [editable, editor, onChangeMarkdown]);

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
      if (originalMarkdown !== undefined && originalMarkdown !== markdown) {
        const beforeBlocks = editor.tryParseMarkdownToBlocks(originalMarkdown || '');
        const beforeStrings = beforeBlocks.map((b) => editor.blocksToMarkdownLossy([b]).trim());
        const afterStrings = editor.document.map((b) => editor.blocksToMarkdownLossy([b]).trim());
        let start = 0;
        let end = afterStrings.length;
        let beforeEnd = beforeStrings.length;
        while (start < end && start < beforeEnd && beforeStrings[start] === afterStrings[start]) {
          start++;
        }
        while (
          end > start &&
          beforeEnd > start &&
          beforeStrings[beforeEnd - 1] === afterStrings[end - 1]
        ) {
          end--;
          beforeEnd--;
        }
        setChangedBlockIds(editor.document.slice(start, end).map((b) => b.id));
      } else {
        setChangedBlockIds([]);
      }
    } catch {
      // Preserve existing editor state if partial markdown fails transient parse
    }
  }, [editor, markdown, originalMarkdown]);

  const handleInsertBlockBelow = useCallback(() => {
    if (!editable) {
      return;
    }
    const anchor = editor.document[editor.document.length - 1];
    if (!anchor) {
      return;
    }
    const inserted = editor.insertBlocks([{ type: 'paragraph' }], anchor, 'after')[0];
    if (inserted) {
      editor.setTextCursorPosition(inserted, 'start');
      editor.focus();
    }
  }, [editable, editor]);

  const handleSplitFirstParagraph = useCallback(() => {
    if (!editable) {
      return;
    }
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
      emitMarkdownChange();
    }
  }, [editable, editor, emitMarkdownChange]);

  const renderSideMenu = useCallback(
    () => (
      <SideMenu>
        <AddBlockButton />
        <DragHandleButton
          dragHandleMenu={() => <CanvasDragHandleMenu onDidSplit={emitMarkdownChange} />}
        />
      </SideMenu>
    ),
    [emitMarkdownChange],
  );

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  return (
    <div
      data-merge-canvas={canvasId}
      data-changed-blocks={changedBlockIds.length > 0 ? changedBlockIds.join(',') : undefined}
      className={variant === 'raw' ? 'workspace-bn-raw w-full' : 'workspace-bn-studio w-full'}
    >
      {variant === 'studio' && editable && (
        <div className="border-border-light bg-surface-secondary mb-2 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border px-2 py-1">
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={handleInsertBlockBelow}>
              <Plus className="icon-xs" />
              <span>{localize('com_workspace_inline_insert_block')}</span>
            </Button>
            {hasMultipleSentences(markdown) && (
              <Button size="sm" variant="ghost" onClick={handleSplitFirstParagraph}>
                <Scissors className="icon-xs" />
                <span>{localize('com_workspace_inline_split_sentences')}</span>
              </Button>
            )}
          </div>
          {changedBlockIds.length > 0 && (
            <span className="bg-status-success-subtle text-status-success-strong rounded px-2 py-0.5 text-xs font-medium">
              {localize('com_workspace_merge_changed_blocks', { count: changedBlockIds.length })}
            </span>
          )}
        </div>
      )}
      <BlockNoteView
        editor={editor}
        editable={editable}
        sideMenu={false}
        theme={isDark ? 'dark' : 'light'}
        onChange={emitMarkdownChange}
      >
        <SideMenuController sideMenu={renderSideMenu} />
      </BlockNoteView>
    </div>
  );
}
