import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  AlertTriangle,
  MessageSquare,
  Activity,
} from '../components/icons';
import { api } from '../lib/api';
import { ConversationDetail, Message, MessageAttachment } from '../types';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { LoadingState } from '../components/ui/Spinner';
import { Tabs } from '../components/ui/Tabs';
import { TraceTab } from '../components/conversation/TraceTab';
import { useTenantContext } from '../contexts/TenantContext';
import { cn } from '../lib/cn';

type DetailTab = 'messages' | 'trace';

function statusVariant(status: string): 'active' | 'closed' | 'default' {
  if (status === 'active' || status === 'human_in_control') return 'active';
  if (status === 'closed') return 'closed';
  return 'default';
}

function statusLabel(status: string): string {
  if (status === 'human_in_control') return 'Human control';
  return status.replace(/_/g, ' ');
}

export default function ConversationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const bottomRef = useRef<HTMLDivElement>(null);
  const { isSuperadmin } = useTenantContext();
  const [activeTab, setActiveTab] = useState<DetailTab>('messages');

  const { data, isLoading } = useQuery<ConversationDetail>({
    queryKey: ['conversations', id],
    queryFn: () => api.get(`/conversations/${id}`).then((r) => r.data),
    refetchInterval: 5_000,
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [data?.messages?.length]);

  const takeover = useMutation({
    mutationFn: () => api.post(`/conversations/${id}/takeover`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['conversations', id] }),
  });

  const release = useMutation({
    mutationFn: () => api.post(`/conversations/${id}/release`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['conversations', id] }),
  });

  if (isLoading) return <LoadingState />;
  if (!data)
    return <p className="text-sm text-red-500">Conversation not found</p>;

  const customerName = data.customer.username ?? data.customer.externalUserId;

  const sortedMessages = [...data.messages].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Back */}
      <Link
        to="/conversations"
        className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Conversations
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">
            {customerName}
          </h1>
          <div className="flex items-center gap-2 mt-1">
            <Badge variant={statusVariant(data.status)}>
              {statusLabel(data.status)}
            </Badge>
            <span className="text-xs text-gray-400 capitalize">
              {data.channel}
            </span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          {data.status !== 'human_in_control' ? (
            <Button
              onClick={() => takeover.mutate()}
              loading={takeover.isPending}
              size="sm"
            >
              Take over
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => release.mutate()}
              loading={release.isPending}
              size="sm"
            >
              Release
            </Button>
          )}
          {(data.status !== 'human_in_control' ? takeover : release).isError && (
            <p role="alert" className="text-xs text-red-600">
              {data.status !== 'human_in_control'
                ? "Couldn't take over the conversation. Try again."
                : "Couldn't release the conversation. Try again."}
            </p>
          )}
        </div>
      </div>

      {/* Handoff banner */}
      {data.needsHandoff && (
        <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-medium text-amber-800">
              This conversation needs attention
            </p>
          </div>
        </div>
      )}

      {data.personalDataScrubbedAt && (
        <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
          <p className="text-sm text-gray-600">
            Personal data was removed automatically on{' '}
            {new Date(data.personalDataScrubbedAt).toLocaleDateString()}: names,
            phones and addresses are replaced with placeholders, photos and
            voice recordings are deleted.
          </p>
        </div>
      )}

      {isSuperadmin && (
        <Tabs<DetailTab>
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="Conversation view"
          options={[
            {
              value: 'messages',
              label: 'Messages',
              icon: <MessageSquare className="h-3.5 w-3.5" />,
            },
            {
              value: 'trace',
              label: 'Trace',
              icon: <Activity className="h-3.5 w-3.5" />,
            },
          ]}
        />
      )}

      {isSuperadmin && activeTab === 'trace' ? (
        id ? (
          <TraceTab conversationId={id} />
        ) : null
      ) : (
        <div className="flex gap-4">
          {/* Chat thread */}
          <div className="flex-1">
            <Card padding={false} className="overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100">
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">
                  Messages
                </p>
              </div>
              <div className="p-4 space-y-3 max-h-[500px] overflow-y-auto">
                {sortedMessages.map((msg, i) => (
                  <div key={msg.id} className="space-y-3">
                    {dayChanged(sortedMessages[i - 1], msg) && (
                      <p className="text-center text-xs text-gray-400">
                        {dayLabel(msg.createdAt)}
                      </p>
                    )}
                    <div
                      className={cn(
                        'flex',
                        msg.direction === 'outbound'
                          ? 'justify-end'
                          : 'justify-start',
                      )}
                    >
                      <div className="max-w-xs space-y-1">
                        <p
                          className={cn(
                            'text-xs font-medium',
                            msg.direction === 'outbound'
                              ? 'text-right text-gray-400'
                              : 'text-gray-400',
                          )}
                        >
                          {msg.role === 'assistant'
                            ? 'AI'
                            : msg.role === 'manager'
                              ? 'Manager'
                              : 'Customer'}
                        </p>
                        <div
                          className={cn(
                            'text-sm px-3.5 py-2.5 rounded-2xl leading-relaxed [overflow-wrap:anywhere]',
                            msg.direction === 'outbound'
                              ? 'bg-gray-900 text-white rounded-br-sm'
                              : 'bg-gray-100 text-gray-900 rounded-bl-sm',
                          )}
                        >
                          {voiceMessages(msg).map((voice, i) => (
                            <VoiceMessage key={i} voice={voice} />
                          ))}
                          {otherAttachments(msg).map((a, j) =>
                            isShownPhoto(a) ? (
                              <CustomerPhoto key={j} url={a.url} />
                            ) : (
                              <p key={j} className="text-xs opacity-70">
                                {attachmentLabel(
                                  a,
                                  msg.direction === 'outbound',
                                )}
                              </p>
                            ),
                          )}
                          {msg.text ||
                            (voiceMessages(msg).length === 0 &&
                              otherAttachments(msg).length === 0 && (
                                <em className="opacity-50">empty</em>
                              ))}
                        </div>
                        <p
                          className={cn(
                            'text-xs text-gray-400',
                            msg.direction === 'outbound' ? 'text-right' : '',
                          )}
                        >
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
                <div ref={bottomRef} />
              </div>
            </Card>
          </div>

          {/* Right panel: state */}
          {data.state && (
            <div className="w-52 shrink-0">
              <Card>
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-3">
                  State
                </p>
                <dl className="space-y-2">
                  <div>
                    <dt className="text-xs text-gray-400">Status</dt>
                    <dd className="text-sm font-medium text-gray-900 capitalize">
                      {data.state.stateStatus?.replace(/_/g, ' ') ?? '—'}
                    </dd>
                  </div>
                  {data.state.selectedProductId && (
                    <div>
                      <dt className="text-xs text-gray-400">Product ID</dt>
                      <dd className="text-xs font-mono text-gray-700 break-all">
                        {data.state.selectedProductId.slice(0, 8)}…
                      </dd>
                    </div>
                  )}
                  {data.state.selectedVariantId && (
                    <div>
                      <dt className="text-xs text-gray-400">Variant ID</dt>
                      <dd className="text-xs font-mono text-gray-700 break-all">
                        {data.state.selectedVariantId.slice(0, 8)}…
                      </dd>
                    </div>
                  )}
                </dl>
              </Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function voiceMessages(msg: Message): MessageAttachment[] {
  return (msg.attachments ?? []).filter((a) => a.type === 'customer_audio');
}

/** Everything but a voice message: a customer's photo is shown (`CustomerPhoto`), the rest is a line saying what it is. */
function otherAttachments(msg: Message): MessageAttachment[] {
  return (msg.attachments ?? []).filter((a) => a.type !== 'customer_audio');
}

/** A customer's photo we hold a copy of; without one (not loaded, deleted) it gets a line like the rest. */
function isShownPhoto(
  a: MessageAttachment,
): a is MessageAttachment & { url: string } {
  return a.type === 'customer_photo' && !!a.url?.startsWith('/uploads/');
}

/** `ours`: sent from the store's account (a manager's message), so a story mention runs the other way. */
function attachmentLabel(a: MessageAttachment, ours: boolean): string {
  switch (a.type) {
    case 'customer_photo':
      if (a.removedAt) return 'Photo (deleted with the personal data)';
      return a.error ? "Photo (couldn't be loaded)" : 'Photo';
    case 'customer_video':
      return 'Video';
    case 'customer_file':
      return 'File';
    case 'story_mention':
      return ours
        ? 'Mentioned them in your story'
        : 'Mentioned you in their story';
    case 'story_reply':
      return 'Replied to your story';
    case 'post_reply':
      return 'Replied to a post';
    case 'post_share':
      return a.reel ? 'Shared a reel' : 'Shared a post';
    case 'post_comment':
      return 'Commented under your post';
    case 'quoted_message':
      return a.quotedText
        ? `Replying to «${a.quotedText}»`
        : 'Replying to an earlier message';
    default:
      return 'Attachment';
  }
}

function dayChanged(prev: Message | undefined, msg: Message): boolean {
  return (
    !prev ||
    new Date(prev.createdAt).toDateString() !==
      new Date(msg.createdAt).toDateString()
  );
}

function dayLabel(createdAt: string): string {
  const date = new Date(createdAt);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** A customer's photo: our copy, the full one opening in a new tab. A fixed size, so loading doesn't move the chat. */
function CustomerPhoto({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return <p className="text-xs opacity-70">Photo (couldn't be loaded)</p>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="block my-1"
    >
      <img
        src={url}
        alt="Customer photo"
        onError={() => setFailed(true)}
        className="h-48 w-48 max-w-full rounded-lg bg-gray-200 object-cover"
      />
    </a>
  );
}

/** A customer's voice message: our copy to listen to, and what the AI agent read. */
function VoiceMessage({ voice }: { voice: MessageAttachment }) {
  let transcript: ReactNode;
  if (voice.transcript) transcript = <p>«{voice.transcript}»</p>;
  else if (voice.transcript === '')
    transcript = (
      <p className="text-xs text-gray-500">No words could be made out</p>
    );
  else if (voice.error)
    transcript = <p className="text-xs text-gray-500">Couldn't be loaded</p>;
  else transcript = <p className="text-xs text-gray-500">Not transcribed</p>;
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-gray-500">
        Voice message{voice.seconds ? ` · ${voice.seconds} s` : ''}
      </p>
      {voice.url && (
        <audio
          controls
          preload="none"
          src={voice.url}
          className="h-8 w-60 max-w-full"
        />
      )}
      {!voice.url && voice.removedAt && (
        <p className="text-xs text-gray-500">
          Recording deleted with the personal data
        </p>
      )}
      {transcript}
    </div>
  );
}
