import { agentProfile } from './agent-profiles';
import type { AgentCapabilities, ChatAgent, Attachment } from './agent';
import type { Frame } from './kimi';

// Live provider declarations outrank a slow discovery response. A write lock
// has its own lifetime and cannot be cleared by a catalog refresh.
export class SessionControls {
  private revision = 0;
  private lock?: string;
  private lockRevision = 0;
  constructor(private target: { capabilities: AgentCapabilities }) {}
  frame(frame: Frame) {
    if (frame.type === 'capabilities') {
      this.revision++;
      this.apply(frame.capabilities);
    } else if (frame.type === 'read_only') {
      this.lockRevision++;
      this.lock = frame.reason || undefined;
      const { readOnly: _, ...caps } = this.target.capabilities;
      this.apply(caps);
    } else return false;
    return true;
  }
  private apply(caps: AgentCapabilities) {
    this.target.capabilities = this.lock ? { ...caps, readOnly: this.lock } : caps;
  }
  discovery() {
    const revision = this.revision,
      lockRevision = this.lockRevision;
    return (caps: AgentCapabilities) => {
      if (revision !== this.revision) return;
      if (lockRevision !== this.lockRevision && !this.lock) {
        const { readOnly: _, ...rest } = caps;
        this.apply(rest);
      } else this.apply(caps);
    };
  }
}

export function canRewind(client: ChatAgent, device: string, session: string, caps: AgentCapabilities) {
  return !!client.revert && (client.canRevert?.(device, session) ?? !!caps.rollback);
}

export function attachmentSupport(target: Parameters<typeof agentProfile>[0], caps: AgentCapabilities) {
  const profile = agentProfile(target);
  return {
    binaryFiles: caps.files && (caps.binaryFiles ?? !!profile.binaryFiles),
    steerAttachments: !!caps.steer && (caps.steerAttachments ?? !!profile.steerAttachments),
  };
}

export function checkAttachments(
  target: Parameters<typeof agentProfile>[0],
  caps: AgentCapabilities,
  attachments?: Attachment[],
  steering = false,
) {
  if (attachments == null) return;
  if (!Array.isArray(attachments) || attachments.length > 8) throw Error('附件格式无效');
  const support = attachmentSupport(target, caps);
  if (steering && attachments.length && !support.steerAttachments) throw Error('该 Agent 追加指令仅支持文本');
  for (const a of attachments) {
    if (typeof a?.mime !== 'string') throw Error('附件格式无效');
    const binary = typeof a.data === 'string' && !!a.data;
    const ok = a.mime.startsWith('audio/')
      ? caps.audio && binary
      : a.mime.startsWith('image/')
        ? caps.images && binary
        : caps.files && (typeof a.text === 'string' || (support.binaryFiles && binary));
    if (!ok) throw Error('当前 Agent 不支持这个附件类型');
  }
}
