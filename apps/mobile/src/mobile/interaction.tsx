import { useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { approvalFor } from '@agento/core/approvals';
import { questionReply, questionsFor } from '@agento/core/questions';
import type { Frame } from '@agento/core/kimi';
import { Icon } from './icon';
import { color, mono } from './theme';
import { success, tap, warning } from './ui/haptics';
import { errorMessage } from '@agento/transport/protocol';
import { NativeButton } from './ui/native-button';

// Approval and question prompts from the Agent. Answers go to the Mac's answer RPC.
export function Interaction({ provider, frame, answer }: { provider: string; frame: Frame; answer(body: unknown): Promise<unknown> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [answers, setAnswers] = useState<Record<string, { ids: string[]; text: string }>>({}), pending = useRef(false);
  const submit = async (body: unknown) => { if (pending.current) return; pending.current = true; setBusy(true); setError(''); try { await answer(body); success(); } catch (e) { warning(); setError(errorMessage(e)); } finally { pending.current = false; setBusy(false); } };
  const request = frame.request || {}, questions: any[] = questionsFor(request), approval = frame.kind === 'approval';
  const grant = approvalFor(provider, frame);
  const [scope, setScope] = useState<string>();
  const scopeChoices = [
    ...(grant?.session ? [{ id: 'session', label: '此对话内允许' }] : []),
    ...(grant?.remember ? [{ id: 'remember', label: request.remember_label }] : []),
  ];
  const display = request.tool_input_display, preview = typeof display === 'string' ? display : display != null ? JSON.stringify(display, null, 2) : '';
  const complete = questions.length > 0 && questions.every(q => answers[q.id]?.ids.length || answers[q.id]?.text.trim());
  const reply = (dismissed = false) => {
    try { void submit({ ...questionReply(request, dismissed ? { dismissed } : { answers }), method: 'click' }); }
    catch (e) { setError(errorMessage(e)); }
  };
  return <View style={{ borderRadius: 18, backgroundColor: color.surface, borderWidth: 0.5, borderColor: color.separator, padding: 16, gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Icon name={approval ? 'hand' : 'question'} size={16} color={color.orange} />
      <Text style={{ fontSize: 16, fontWeight: '600', color: color.label, flex: 1 }}>{approval ? '需要你的确认' : 'Agent 有问题要问你'}</Text>
      {approval && !!request.tool_name && <Text style={{ fontFamily: mono, fontSize: 12, color: color.secondary }}>{String(request.tool_name)}</Text>}
    </View>
    {approval ? <>
      <Text selectable style={{ fontSize: 16, lineHeight: 22, color: color.label }}>{String(request.action || '是否允许这次操作？')}</Text>
      {!!preview && <ScrollView style={{ maxHeight: 180, borderRadius: 10, backgroundColor: color.code }} nestedScrollEnabled><Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 18, color: color.secondary, padding: 10 }}>{preview.slice(0, 20000)}</Text></ScrollView>}
      {Array.isArray(request.permissions_text) && request.permissions_text.map((line: string, i: number) =>
        <Text key={i} selectable style={{ color: color.secondary }}>{String(line)}</Text>)}
      {grant?.canApprove && scopeChoices.map(choice => <Pressable key={choice.id}
        accessibilityRole="checkbox" accessibilityState={{ checked: scope === choice.id }}
        disabled={busy} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 }}
        onPress={() => setScope(scope === choice.id ? undefined : choice.id)}>
        <View style={{ width: 21, height: 21, borderRadius: 6, borderWidth: 1, borderColor: color.secondary, justifyContent: 'center', alignItems: 'center' }}>
          {scope === choice.id && <Icon name="check" size={14} color={color.tint} />}
        </View>
        <Text style={{ flex: 1, color: color.label }}>{choice.label}</Text>
      </Pressable>)}
      {scope === 'remember' && !!request.remember_detail && <Text style={{ color: color.secondary }}>{request.remember_detail}</Text>}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <NativeButton title="拒绝" role="cancel" disabled={busy} onPress={() => void submit({ kind: 'approval', decision: 'rejected' })} />
        <NativeButton title={busy ? '正在提交…' : scope ? '允许' : request.approve_label || '允许这一次'} prominent disabled={busy || request.can_approve === false} onPress={() => void submit({ kind: 'approval', decision: 'approved', scope })} />
      </View>
    </> : <>
      {questions.map(q => <View key={q.id} style={{ gap: 8 }}>
        <Text style={{ fontSize: 16, lineHeight: 22, color: color.label, fontWeight: '500' }}>{q.title}{q.multi ? '（可多选）' : ''}</Text>
        {!!q.body && <Text style={{ fontSize: 14, color: color.secondary }}>{q.body}</Text>}
        <View style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: color.fill }}>
          {q.options.map((o: any, i: number) => {
            const on = answers[q.id]?.ids.includes(o.id);
            return <Pressable key={o.id} accessibilityRole={q.multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: !!on, disabled: busy }} disabled={busy} onPress={() => {
              tap();
              setAnswers(prev => {
                const { ids, text } = prev[q.id] || { ids: [], text: '' };
                const next = ids.includes(o.id) ? ids.filter(id => id !== o.id) : [...ids, o.id];
                return { ...prev, [q.id]: q.multi ? { ids: next, text } : { ids: [o.id], text: '' } };
              });
            }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11, borderTopWidth: i ? 0.5 : 0, borderTopColor: color.separator, opacity: pressed ? 0.6 : 1 })}>
              <View style={{ flex: 1, gap: 2 }}><Text style={{ fontSize: 15, color: color.label }}>{o.label}</Text>{!!o.description && <Text style={{ fontSize: 13, color: color.secondary }}>{o.description}</Text>}</View>
              {on && <Icon name="check" size={15} color={color.tint} weight="semibold" />}
            </Pressable>;
          })}
        </View>
        {q.other && <TextInput accessibilityLabel={q.title} placeholder={q.placeholder} placeholderTextColor={color.tertiary}
          secureTextEntry={q.secret} autoCorrect={q.secret ? false : undefined} editable={!busy} maxLength={32000}
          value={answers[q.id]?.text ?? ''} onChangeText={text => setAnswers(prev => ({ ...prev, [q.id]: { ids: q.multi ? prev[q.id]?.ids || [] : [], text } }))} style={{ fontSize: 15, color: color.label, backgroundColor: color.fill, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }} />}
      </View>)}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <NativeButton title="跳过" role="cancel" disabled={busy} onPress={() => reply(true)} />
        <NativeButton title={busy ? '正在提交…' : '提交回答'} prominent disabled={busy || !complete} onPress={() => reply()} />
      </View>
    </>}
    {!!error && <Text accessibilityRole="alert" style={{ fontSize: 13, color: color.red }}>{error}</Text>}
  </View>;
}
