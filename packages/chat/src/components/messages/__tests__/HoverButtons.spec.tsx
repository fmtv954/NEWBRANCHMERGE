/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { TConversation, TMessage } from 'librechat-data-provider';
import type { MessageAudioProps, MessagesHost } from '../../../react/messages/host';
import type { ChatContract } from '../../../react/chat/contract';
import { createMessagesHost } from '../../../__fixtures__/messagesHost';
import { MessagesHostProvider } from '../../../react/messages/host';
import { ChatContext } from '../../../react/chat/context';
import { initEnglish } from '../../../__fixtures__/i18n';
import HoverButtons from '../HoverButtons';

beforeAll(async () => {
  await initEnglish();
});

const conversation = {
  conversationId: 'convo-1',
  endpoint: EModelEndpoint.agents,
} as TConversation;

const question = {
  messageId: 'user-1',
  conversationId: 'convo-1',
  parentMessageId: null,
  isCreatedByUser: true,
  text: 'What is 2 + 2?',
} as TMessage;

const answer = {
  messageId: 'assistant-1',
  conversationId: 'convo-1',
  parentMessageId: 'user-1',
  isCreatedByUser: false,
  text: 'The answer is 4.',
} as TMessage;

const erroredAnswer = {
  ...answer,
  error: true,
} as TMessage;

function renderButtons(
  overrides: Partial<MessagesHost> = {},
  isSubmitting = false,
  msg: TMessage = answer,
) {
  const chat = { index: 0, isSubmitting } as ChatContract;
  return render(
    <ChatContext.Provider value={chat}>
      <MessagesHostProvider host={createMessagesHost(overrides)}>
        <HoverButtons
          index={0}
          isLast={true}
          isEditing={false}
          message={msg}
          conversation={conversation}
          enterEdit={jest.fn()}
          regenerate={jest.fn()}
          handleContinue={jest.fn()}
          copyToClipboard={jest.fn()}
          getCanCopy={() => true}
          latestMessageId={msg.messageId}
        />
      </MessagesHostProvider>
    </ChatContext.Provider>,
  );
}

describe('HoverButtons', () => {
  it('draws no read-aloud control when the host renders none', () => {
    renderButtons();

    expect(screen.queryByTestId('read-aloud-button')).toBeNull();
    expect(screen.getByTestId('copy-response-button')).toHaveAccessibleName('Copy to clipboard');
  });

  it('withholds Edit and duplicate Regenerate on settled AI responses while keeping Edit on user prompts', () => {
    const { unmount } = renderButtons({ useGetMessages: () => () => [question, answer] });

    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
    unmount();

    renderButtons({ useGetMessages: () => () => [question, answer] }, false, question);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
  });

  it('hands the host the spoken text and draws its control as a toolbar button', () => {
    const renderMessageAudio = jest.fn(({ renderButton }: MessageAudioProps) =>
      renderButton?.({ onClick: jest.fn(), title: 'Read aloud', icon: null }),
    );
    renderButtons({ renderMessageAudio });

    expect(renderMessageAudio).toHaveBeenCalledWith(
      expect.objectContaining({ index: 0, messageId: answer.messageId, content: answer.text }),
    );
    expect(screen.getByTestId('read-aloud-button')).toHaveAccessibleName('Read aloud');
  });

  it('offers rerun on an errored assistant row once the host thread shows the parent is the user turn', () => {
    renderButtons({ useGetMessages: () => () => [question, erroredAnswer] }, false, erroredAnswer);

    expect(screen.getByTestId('regenerate-generation-button')).toBeEnabled();
    expect(screen.getByTestId('regenerate-generation-button')).toHaveAccessibleName('Regenerate');
  });

  it('withholds rerun when the host thread holds no parent to replay', () => {
    renderButtons({ useGetMessages: () => () => [erroredAnswer] }, false, erroredAnswer);

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while a queued follow-up is about to start', () => {
    renderButtons(
      {
        useGetMessages: () => () => [question, erroredAnswer],
        useHasPendingTurn: (conversationId) => conversationId === conversation.conversationId,
      },
      false,
      erroredAnswer,
    );

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while the pane is generating', () => {
    renderButtons({ useGetMessages: () => () => [question, erroredAnswer] }, true, erroredAnswer);

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });
});
