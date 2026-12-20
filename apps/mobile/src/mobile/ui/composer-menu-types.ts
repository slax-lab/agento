import type { AgentCapabilities, SendOptions } from '@agento/core/agent';
import type { ContextUsage } from '@agento/core/context';
export type ComposerMenuProps = {
  caps: AgentCapabilities | null; options: SendOptions; change(patch: Partial<SendOptions>): void;
  current: { model?: string; effort?: string; permission?: string }; disabled: boolean;
  attach(source: 'photos' | 'camera' | 'files'): void; goal(): void; goalMode: boolean; context?: ContextUsage;
};
export const effortName = (e: string) => ({ none: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极高', persistent: '持续' } as Record<string, string>)[e] || e;

// Selection is local to the next send. A missing catalog entry must not
// erase the session's actual model, even while a cached chat is opening.
export function composerModel(
  models: AgentCapabilities['models'],
  current: ComposerMenuProps['current'],
  options: SendOptions = {},
) {
  const id = options.model || current.model;
  const normalized = id?.trim().toLowerCase();
  const model = models.find(m => m.id === id) || (normalized
    ? models.find(m => m.id.toLowerCase() === normalized || m.name.toLowerCase() === normalized)
    : models.find(m => m.isDefault));
  const efforts = model?.efforts || [];
  const currentEffort = !options.model || options.model === current.model ? current.effort : undefined;
  const requested = options.effort || currentEffort;
  const effort = requested && (!efforts.length || efforts.includes(requested)) ? requested : model?.defaultEffort;
  return { model, title: model?.name || id, efforts, effort };
}
