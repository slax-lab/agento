import { Text, VStack } from '@expo/ui/swift-ui';
import { font, padding } from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

type Counts = { running: number; waiting: number };
function AgentStatus(props: Counts, env: LiveActivityEnvironment) {
  'widget';
  const title = env.isStale ? '打开 App 更新任务状态' : props.waiting ? '等待你处理' : '正在执行';
  return {
    banner: <VStack modifiers={[padding({ all: 16 })]}>
      <Text modifiers={[font({ size: 16, weight: 'semibold' })]}>Agent Connect</Text>
      <Text>{title + ' · ' + props.running + ' 进行中 · ' + props.waiting + ' 待处理'}</Text>
    </VStack>,
    compactLeading: <Text>AC</Text>, compactTrailing: <Text>{String(props.running + props.waiting)}</Text>,
    minimal: <Text>{String(props.running + props.waiting)}</Text>,
    expandedLeading: <Text>Agent Connect</Text>, expandedTrailing: <Text>{title}</Text>,
    expandedBottom: <Text>{props.running + ' 进行中 · ' + props.waiting + ' 待处理'}</Text>,
  };
}
const factory = createLiveActivity('AgentStatus', AgentStatus);
export async function display(running: number, waiting: number) {
  const current = factory.getInstances()[0];
  if (!running && !waiting) return current?.end('immediate');
  const stale = new Date(Date.now() + 90000);
  if (current) await current.update({ running, waiting }, stale);
  else factory.start({ running, waiting }, undefined, stale);
}
