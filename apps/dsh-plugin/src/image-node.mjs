// Project a second view of the same durable tool result, not a new assistant
// message. A turn-level node stays visible when DSH folds the process.
const kind = 'agent-connect-images';
export const imageNode = {
  kind,
  target: 'chat',
  match: {
    'tool/result': (event) => {
      const { message, meta } = event.data;
      if (meta?.agentConnectImages !== true || typeof message?.toolCallId !== 'string' ||
          !message.toolCallId.startsWith('agent-connect-') || message.isError || event.surfaceOp !== 'append') return null;
      return { id: message.toolCallId, role: 'start' };
    },
  },
  start: (_, match) => match.event.data.message.content,
  update: (context) => context.state,
  buildViewNode(context) {
    const match = context.start ?? context.matches[0];
    if (!match) return null;
    const content = context.state ?? match.event.data.message.content;
    const images = content.filter(block => block.type === 'image' && block.attachment?.attachmentId)
      .map(({ attachment }) => ({ attachment }));
    if (!images.length) return null;
    return {
      key: context.key, id: context.id, kind, target: 'chat',
      anchorSeq: match.event.seq, location: match.location, groupTree: 'turn',
      visibility: 'visible', data: { images },
    };
  },
};
