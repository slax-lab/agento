// A projectless service controls its own working directory. Never pass a DSH path.
export const services = {
  'workbuddy-pc': {
    name: 'WorkBuddy 电脑助手',
    url: 'https://www.workbuddy.cn/openapi/v2',
    fixed: true,
    projectless: true,
  },
  workbuddy: {
    name: 'WorkBuddy 云端任务',
    url: 'https://www.workbuddy.cn/openapi/v2',
    fixed: true,
    projectless: true,
  },
  'opencode-server': { name: 'OpenCode Server', url: 'http://127.0.0.1:4096' },
  qwen: { name: 'Qwen Code Serve', url: 'http://127.0.0.1:41242' },
  hermes: { name: 'Hermes API Server', url: 'http://127.0.0.1:8642', projectless: true },
  openclaw: { name: 'OpenClaw Gateway', url: 'ws://127.0.0.1:18789', projectless: true },
  ahp: { name: 'Microsoft AHP', url: 'ws://127.0.0.1:8080' },
};
