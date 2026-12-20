import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { WebSocket } from 'ws';

export function gatewayKey() {
  return generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
}

function handshake(token: string, pem: string, challenge: any, approvals:boolean, admin:boolean) {
  const { nonce, ts } = challenge || {};
  if (typeof nonce !== 'string' || !nonce || !Number.isSafeInteger(ts) || ts < 0) throw Error('无效的 Gateway 握手');
  const key = createPrivateKey(pem);
  const raw = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  const id = createHash('sha256').update(raw).digest('hex');
  const scopes = ['operator.read', 'operator.write',...(approvals?['operator.approvals']:[]),...(admin?['operator.admin']:[])];
  const client = { id: 'gateway-client', mode: 'backend', platform: 'macos', version: '1.0.0', displayName: 'Agento' };
  const payload = ['v3', id, client.id, client.mode, 'operator', scopes.join(','), ts, token, nonce, client.platform, ''].join('|');
  const signature = sign(null, Buffer.from(payload), key).toString('base64url');
  return { minProtocol: 3, maxProtocol: 4, client, role: 'operator', scopes, caps: ['tool-events'], auth: { token },
    device: { id, publicKey: raw.toString('base64url'), signature, signedAt: ts, nonce } };
}

// Every request belongs to a single socket. In particular, never replay a
// chat.send after a disconnect: the gateway may already have accepted it.
export class ClawGateway {
  private methods = new Set<string>();
  supports(method: string) { return this.methods.has(method); }
  private grants = new Set<string>();
  private subscriptions = new Map<string,string>();
  allows(scope:string){
    if(scope==='operator.admin'&&!this.admin)return false;
    return this.grants.has(scope);
  }
  async subscribe(key:string){
    if(!this.supports('sessions.messages.subscribe')||!this.supports('sessions.messages.unsubscribe')||this.subscriptions.has(key))return;
    const subscriptionId=randomUUID(), socket=this.ws;
    const approvals=this.approvals&&this.allows('operator.approvals')&&this.supports('approval.resolve');
    this.subscriptions.set(key,subscriptionId);
    try{
      const result=await this.request('sessions.messages.subscribe',{key,subscriptionId,includeLiveToolOutput:true,...(approvals&&{includeApprovals:true})});
      if(socket!==this.ws||this.subscriptions.get(key)!==subscriptionId)return;
      const replay=result?.approvalReplay;
      if(approvals&&replay?.sessionKey===key&&Array.isArray(replay.approvals)){
        for(const approval of replay.approvals)this.event?.('session.approval',{sessionKey:key,approval});
      }
    }catch{
      // Older gateways retain chat.history polling.
      if(socket===this.ws)this.subscriptions.set(key,'');
    }
  }
  unsubscribe(key:string){
    const subscriptionId=this.subscriptions.get(key);
    this.subscriptions.delete(key);
    if(subscriptionId&&this.ws?.readyState===WebSocket.OPEN)
      void this.request('sessions.messages.unsubscribe',{key,subscriptionId}).catch(()=>{});
  }
  private ws?: WebSocket;
  private ready?: Promise<void>;
  private pending = new Map<string, { resolve(data: any): void; reject(error: Error): void }>();
  constructor(private url: string, private token: string, private key: string, private changed: (key: string, state: string) => void,private event?:(event:string,payload:any)=>void,private approvals=false,private admin=false) {}
  close(error = Error('OpenClaw 连接已关闭')) {
    const socket = this.ws;
    this.ws = this.ready = undefined;
    this.subscriptions.clear();this.grants.clear();this.methods.clear();
    if(socket)this.event?.('gateway.disconnect',{});
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    socket?.terminate();
  }
  private connect() {
    let socket: WebSocket;
    try {
      socket = this.ws = new WebSocket(this.url, { handshakeTimeout: 10000, maxPayload: 16 << 20 });
    } catch {
      throw Error('无法连接 OpenClaw，请检查网关地址');
    }
    return new Promise<void>((resolve, reject) => {
      const fail = (e = Error('OpenClaw 连接中断，请检查网关地址或设备配对')) => {
        clearTimeout(timer);
        if (this.ws === socket) this.close(e);
        reject(e);
      };
      const timer = setTimeout(() => fail(), 15000);
      let started = false;
      socket.on('error', () => fail());
      socket.on('close', () => fail());
      socket.on('message', data => {
        if (this.ws !== socket) return;
        try {
          const msg = JSON.parse(data.toString());
          if (!started && msg.type === 'event' && msg.event === 'connect.challenge') {
            started = true;
            this.request('connect', handshake(this.token, this.key, msg.payload,this.approvals,this.admin)).then(hello => {
              if (hello?.type !== 'hello-ok') return fail();
              this.grants=new Set(Array.isArray(hello.auth?.scopes)?hello.auth.scopes:[]);
              this.methods = new Set(Array.isArray(hello.features?.methods) ? hello.features.methods : []);
              clearTimeout(timer);
              resolve();
            }, fail);
          } else if (msg.type === 'res') {
            const pending = this.pending.get(msg.id);
            if (!pending) return;
            this.pending.delete(msg.id);
            if (msg.ok) pending.resolve(msg.payload);
            else pending.reject(Error(/pair/i.test(msg.error?.message + ' ' + msg.error?.code)
              ? '请在 OpenClaw 网关批准 Agento 设备配对，再重新连接'
              : 'OpenClaw 请求失败，请检查网关令牌、转发参数和权限'));
          } else if (msg.type==='event') {
            if(msg.event==='chat')this.changed(msg.payload?.sessionKey,msg.payload?.state);
            this.event?.(msg.event,msg.payload);
          }
        } catch { fail(); }
      });
    });
  }
  private request(method: string, params: object) {
    return new Promise<any>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.close();
        reject(Error('OpenClaw 请求超时'));
      }, 20000);
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); },
        reject: e => { clearTimeout(timer); reject(e); } });
      this.ws!.send(JSON.stringify({ type: 'req', method, params, id }));
    });
  }
  async call(method: string, params: object) {
    await (this.ready ??= this.connect());
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw Error('网关已断开');
    return this.request(method, params);
  }
}
