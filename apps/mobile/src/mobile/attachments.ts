import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import type { AgentCapabilities, Attachment } from '@agento/core/agent';

// Documents stay UTF-8 where possible. Binary support is negotiated per device.
const textFile = (name: string, mime: string) => mime.startsWith('text/') || /json|javascript|xml|yaml|x-sh/.test(mime) || /\.(md|txt|log|csv|json|ts|tsx|js|jsx|py|swift|go|rs|yaml|yml|toml|html|css|sh|sql|java|kt|c|cc|cpp|h|rb|php)$/i.test(name);
const limit = 8 * 1024 * 1024;
export async function pickPhotos(caps: AgentCapabilities, count: number, camera = false): Promise<Attachment[]> {
  if (!caps.images) throw new Error('当前 Agent 不支持图片');
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], base64: true, quality: 0.85, allowsMultipleSelection: !camera, selectionLimit: Math.max(1, 8 - count), exif: false };
  if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error('请在系统设置中允许 Agent Connect 使用相机');
  const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return [];
  return result.assets.map(a => {
    const data = a.base64 || '', size = Math.floor(data.length * 3 / 4);
    if (size > limit) throw new Error(`${a.fileName || '图片'} 超过 8 MB`);
    return { id: Crypto.randomUUID(), name: a.fileName || `photo-${Date.now()}.jpg`, mime: a.mimeType || 'image/jpeg', size, data };
  });
}
export async function pickFiles(caps: AgentCapabilities, count: number): Promise<Attachment[]> {
  const result = await DocumentPicker.getDocumentAsync({ type: caps.files ? '*/*' : 'image/*', multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  if (count + result.assets.length > 8) throw new Error('最多添加 8 个附件');
  const out: Attachment[] = [];
  for (const asset of result.assets) {
    const file = new File(asset.uri);
    try {
      if (file.size > limit) throw new Error(`${asset.name} 超过 8 MB`);
      const mime = asset.mimeType || file.type || 'application/octet-stream', image = mime.startsWith('image/');
      if (image ? !caps.images : !caps.files) throw new Error('当前 Agent 不支持这个附件类型');
      const binary = !image && (!textFile(asset.name, mime) || /\.mobileprovision$/i.test(asset.name));
      if (binary && !caps.binaryFiles) throw new Error(`${asset.name} 不是文本文件。Agent 的文件入口只接受文本文件和图片。`);
      out.push({ id: Crypto.randomUUID(), name: asset.name, mime, size: file.size, ...(image || binary ? { data: await file.base64() } : { text: await file.text() }) });
    } finally { if (file.exists) file.delete(); }
  }
  return out;
}
// Chunked upload over the relay; the Mac assembles the Attachment for this reader only.
export async function uploadAttachments(request: (method: string, params: any) => Promise<any>, key: string, attachments: Attachment[]) {
  for (const a of attachments) {
    const field = a.text != null ? 'text' : 'data', content = a[field] || '';
    for (let offset = 0; offset < content.length || offset === 0; offset += 40000) await request('attachment', { key, id: a.id, name: a.name, mime: a.mime, size: a.size, field, offset, total: content.length, chunk: content.slice(offset, offset + 40000) });
  }
  return attachments.map(a => a.id);
}
